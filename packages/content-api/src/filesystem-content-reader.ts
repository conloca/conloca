import { isUtf8 } from 'node:buffer';
import { mkdir, open, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import matter from 'gray-matter';
import { type ClaimEntry, type ContentIndex, unknownSiteMessage } from './content-index.js';
import { checkMdxPagesPathname, type PathnameRefusal } from './content-operations.js';
import {
  type ContentPathLayout,
  invalidLocaleMessage,
  parseContentPathLayout,
  parseLocaleFilename,
} from './content-path.js';
import { calculateEtagsFromMdxBuffer, findMdxContentStartPosition } from './etag-utils.js';
import { FRONT_MATTER, frontMatterBlock } from './front-matter.js';
import { idFromPlace } from './header-parser.js';
import { takeDocumentHistory } from './mdx-frontmatter.js';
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

export interface ExternalPageFolder {
  site: string;
  root: string;
  defaultLocale: string;
  locales: ReadonlySet<string>;
}

/** The owning API keeps the index, current version log and lock-protected writes. */
interface FileReadContext {
  readonly absoluteContentRoot: string;
  readonly externalPages: ReadonlyMap<string, ExternalPageFolder>;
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

/** The problems of a file whose content could not be parsed; its text may still name its id. */
const UNREADABLE_REASONS = new Set(['parse-failed', 'malformed-json', 'repair-failed']);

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

type DataFile = Partial<Omit<VXJSONFile, 'content'>> & Pick<ContentData, 'data'>;

/** Parses a data file; anything but a JSON object is refused, as it has no place for an id. */
function parseDataFile(text: string): DataFile {
  const file = JSON.parse(text);
  if (typeof file !== 'object' || file === null || Array.isArray(file)) {
    throw new TypeError('A data file must hold a JSON object.');
  }
  return file;
}

/** A string, and when it is a key its colon and scalar value; or a bracket. */
const JSON_TOKEN = /("[^"\\]*(?:\\.[^"\\]*)*")(?:(\s*:\s*)("[^"\\]*(?:\\.[^"\\]*)*"|[^\s"{}[\],]+)?)?|[{}[\]]/g;

/**
 * The text of a JSON object, which has an id, with `fields` set at its root and all else as its author wrote it:
 * parsing and serializing it instead would round long numbers and drop repeated keys.
 */
function withRootFields(text: string, fields: Record<string, string>): string {
  const added = new Map(Object.entries(fields));
  let depth = 0;
  const replaced = text.replace(JSON_TOKEN, (token: string, key?: string, colon?: string, value?: string) => {
    if (key === undefined) {
      depth += token === '{' || token === '[' ? 1 : -1;
      return token;
    }
    if (depth !== 1 || value === undefined) return token;
    const name: string = JSON.parse(key);
    if (!Object.hasOwn(fields, name)) return token;
    added.delete(name);
    return `${key}${colon}${JSON.stringify(fields[name])}`;
  });
  const start = replaced.indexOf('{') + 1;
  const rest = replaced.slice(start);
  const gap = rest.slice(0, rest.length - rest.trimStart().length);
  const lines = Array.from(added, ([name, value]) => `${gap}${JSON.stringify(name)}: ${JSON.stringify(value)}`);
  if (lines.length > 0) lines.push('');
  return `${replaced.slice(0, start)}${lines.join(',')}${rest}`;
}

/** The id written at the top level of a file that does not parse. */
function writtenId(filePath: string, text: string): string | undefined {
  if (filePath.endsWith('.mdx')) return /^id:[ \t]*["']?([^\s"'#]+)/m.exec(text)?.[1];
  let depth = 0;
  for (const [token, key, , value] of text.matchAll(JSON_TOKEN)) {
    if (key === undefined) depth += token === '{' || token === '[' ? 1 : -1;
    else if (depth === 1 && key === '"id"' && value?.startsWith('"')) return value.slice(1, -1);
  }
  return undefined;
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
   * behavior (file renames, canonical-form rewrites, timestamp backfill).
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

    // Filed once every file is read: one that declares an id claims it before
    // one whose path gives the same id, as in ContentIndex.indexAll.
    const entries: ClaimEntry[] = [];

    // One 4KB buffer per file in a batch: the batch is read in parallel, so
    // two files sharing a buffer overwrite each other's bytes mid-parse.
    // parseFileHeaderWithRepair owns the buffer contract (reads up to 4096
    // bytes from offset 0).
    const buffers = Array.from({ length: Math.min(files.length, OPTIMAL_BATCH_SIZE) }, () => new Uint8Array(4096));

    for (let i = 0; i < files.length; i += OPTIMAL_BATCH_SIZE) {
      const batch = files.slice(i, i + OPTIMAL_BATCH_SIZE);
      // oxlint-disable-next-line no-await-in-loop -- finish this batch before the next batch reuses its buffers.
      const reads = await Promise.allSettled(
        batch.map((filePath, batchIndex) => this.parseFileHeaderWithRepair(filePath, buffers[batchIndex])),
      );
      // Files are read at once but filed in scan order, so the same file wins a contested id or path on every start.
      for (const [batchIndex, filePath] of batch.entries()) {
        const read = reads[batchIndex];
        try {
          if (read.status === 'rejected') throw read.reason;
          const result = read.value;
          if (!result) continue;
          // Same reason as the shared indexAll loop: a page under a site
          // sites.json does not declare would be filed nowhere and
          // silently vanish from every lookup and build.
          if (
            result.manifest.kind === 'page' &&
            result.manifest.site &&
            !this.context.contentIndex.hasSite(result.manifest.site)
          ) {
            this.context.recordIndexProblem(filePath, 'unknown-site', unknownSiteMessage(result.manifest.site));
            continue;
          }
          entries.push({ path: filePath, ...result });
        } catch (error) {
          console.error(`Failed to index ${filePath}: ${messageOf(error)}`);
          this.context.recordIndexProblem(filePath, 'index-error', messageOf(error));
        }
      }
    }
    this.context.contentIndex.addAllClaimed(
      entries,
      (path, reason, message) => {
        if (reason === 'index-error') console.error(`Failed to index ${path}: ${message}`);
        this.context.recordIndexProblem(path, reason, message);
      },
      await this.unreadableClaims(),
    );
  }

  /** Each `id::locale` named by a file the index reports as not parseable, with that file's path. */
  async unreadableClaims(): Promise<Map<string, string>> {
    const claims = new Map<string, string>();
    await Promise.all(
      this.context.contentIndex.getProblems().map(async ({ path, reason }) => {
        const locale = UNREADABLE_REASONS.has(reason) && this.parseFilePath(path)?.locale;
        if (!locale) return;
        // A file deleted since holds nothing.
        const id = writtenId(path, await readFile(path, 'utf8').catch(() => ''));
        if (id !== undefined) claims.set(`${id}::${locale}`, path);
      }),
    );
    return claims;
  }

  async parseFileHeaderWithRepair(
    originalFilePath: string,
    prefix: Uint8Array,
  ): Promise<{
    manifest: ContentManifest;
    locale: string;
    localeVersion: LocaleVersion;
    bytesRead: number;
    content?: ContentData;
    idFromPath: boolean;
  } | null> {
    let bytesRead = 0;
    let buffer = prefix;
    const filePath = originalFilePath;

    // Other JSON kept under data/, such as a schema, is not an entry: reading it as one could add dates to it.
    if (filePath.endsWith('.json') && !this.parseFilePath(filePath)) {
      const message = 'Its path is not data/<collection>/<name>.<locale>.json, so it is not indexed.';
      console.warn(`Skipping ${filePath}: ${message}`);
      this.context.recordIndexProblem(filePath, 'unsupported-locale-path', message);
      return null;
    }

    try {
      if (filePath.endsWith('.json')) {
        buffer = await this.readDataFile(filePath);
        bytesRead = buffer.byteLength;
      } else {
        bytesRead = await readFilePrefix(filePath, buffer);
      }
      // Front matter that runs past the prefix (a native page's redirect history grows with each move) is read whole:
      // its cut YAML would fail to parse or lose the fields past the cut.
      if (filePath.endsWith('.mdx') && bytesRead === buffer.byteLength && findMdxContentStartPosition(buffer) === -1) {
        buffer = await readFile(filePath);
        bytesRead = buffer.byteLength;
      }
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

      // Files under a site's docs folder (sites.json `mdxPages`) are that site's
      // external kind:'page' + type:'mdx' pages, independent of the directory
      // tree rooted at absoluteContentRoot. The folder prefix is stripped here;
      // locale lives as a directory segment ({locale}/{slug}.mdx for
      // non-default locales, {slug}.mdx at the root for the default locale).
      const folder = this.externalFolderFor(read.filePath);
      if (folder) {
        const layout = this.externalPageLayout(read.filePath, folder);
        header = layout && { read, layout, metadata: parse4KBMDX(buffer, bytesRead) };
      } else if (read.parts[0] === 'fragments') {
        header = await this.fragmentHeader(read, buffer);
      } else if (read.parts[0] === 'data') {
        header = this.dataHeader(read, buffer);
      } else {
        header = this.pageHeader(read, buffer);
      }
      if (!header) return null;
      const parsedData = header.metadata;

      let declaredId = parsedData.id;
      if (!declaredId && filePath.endsWith('.vxjson') && bytesRead === prefix.byteLength) {
        // Written after a long file's content, the id lies past the prefix.
        const whole: Partial<VXJSONFile> = JSON.parse(await readFile(header.read.filePath, 'utf8'));
        declaredId = whole.id;
      }

      // Check if the file is missing its dates. A data file was already repaired as it was read; one that could not be
      // is served from memory. A file without an id is only read: a save writes its id and dates. Its id comes from its
      // place in the content layout, where data/ holds only .json files: repairedHeader reports any other.
      const needsRepair =
        !filePath.endsWith('.json') &&
        (declaredId ? !parsedData.created || !parsedData.modified : header.layout.kind === 'data');

      const id = declaredId || idFromPlace(header.layout);
      const localeVersion = this.localeVersionForHeader(header);
      if (header.layout.kind === 'page' && filePath.endsWith('.mdx')) {
        localeVersion.mdxPageSource = folder ? 'external' : 'native';
        if (!folder) {
          const history = takeDocumentHistory(localeVersion.meta);
          if (history) localeVersion.previousPathnames = history;
        }
      }
      const manifest = this.manifestForHeader(header, id, localeVersion);

      // Check if we need to repair the file first (missing required fields)
      const indexed = needsRepair
        ? await this.repairedHeader(header, manifest, localeVersion)
        : await this.completeHeader(header, buffer, manifest, localeVersion);
      return indexed && { ...indexed, idFromPath: !declaredId };
    } catch (error) {
      console.error(`Error indexing ${originalFilePath}: ${messageOf(error)}`);
      this.context.recordIndexProblem(originalFilePath, 'parse-failed', messageOf(error));
      return null;
    }
  }

  /**
   * Reads a data file whole, as no part of its JSON can be read alone. One with an id but without its dates gets them
   * on disk; the bytes returned are the file's after that, so a repair that was not written is never indexed as saved.
   */
  private async readDataFile(filePath: string): Promise<Uint8Array> {
    const bytes = await readFile(filePath);
    let data: DataFile;
    try {
      data = parseDataFile(textDecoder.decode(bytes));
    } catch {
      return bytes; // dataHeader reports it.
    }
    // Text decoded from other encodings has lost characters, so writing it back would lose them on disk.
    if (!data.id || (data.created && data.modified) || !isUtf8(bytes)) return bytes;

    const now = new Date().toISOString();
    const fields: Record<string, string> = {};
    if (data.type !== 'json') fields.type = 'json';
    if (!data.created) fields.created = now;
    if (!data.modified) fields.modified = now;
    const text = bytes.toString('utf8');
    await this.context.writeRepairIfUnchanged(filePath, text, withRootFields(text, fields));
    return readFile(filePath);
  }

  /**
   * Perform read-repair by writing back the file with missing dates, or with its content last.
   * This ensures stable timestamps across restarts. An id is never written: see {@link idFromPlace}.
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
        return await this.repairMdxFile(filePath, now);
      }
      return await this.repairVxjsonFile(filePath, now);
    } catch (error) {
      console.error(`Failed to perform read-repair on ${filePath}:`, error);
      return null;
    }
  }

  /** The content root's files first, then each docs folder's in sites.json order: the first file to claim an id wins. */
  async scanContentFiles(): Promise<string[]> {
    const contentRoot = this.context.absoluteContentRoot;

    const folders = new Set([...this.context.externalPages.values()].map(({ root }) => root));
    const scanRoots = new Set([contentRoot, ...folders]);
    async function scan(files: string[], dir: string, external: boolean, inDataDir = false) {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (scanRoots.has(fullPath)) continue; // Each nested root is scanned separately.
            // Check if we're entering the data/ directory
            const isDataDir = dir === contentRoot && entry.name === 'data';
            // oxlint-disable-next-line no-await-in-loop -- finish the current subtree before the next entry, preserving depth-first discovery.
            await scan(files, fullPath, external, inDataDir || isDataDir);
          } else if (entry.isFile()) {
            // Include .vxjson and .mdx files everywhere
            // Include .json files only in the data/ directory
            if (entry.name.endsWith('.mdx') || (!external && entry.name.endsWith('.vxjson'))) {
              files.push(fullPath);
            } else if (!external && inDataDir && entry.name.endsWith('.json')) {
              files.push(fullPath);
            }
          }
        }
      } catch {
        // Directory doesn't exist yet
      }
    }

    // Roots are walked at once, but their files are joined in root order.
    const perRoot = await Promise.all(
      [...scanRoots].map(async (root) => {
        const files: string[] = [];
        await scan(files, root, root !== contentRoot);
        return files;
      }),
    );
    return perRoot.flat();
  }

  getFilePath(manifest: ContentIdentity, at: LocalePathData & { sourcePath?: string }): string {
    if (at.sourcePath) return at.sourcePath;
    const { locale, name, pathname } = at;
    if (manifest.kind === 'fragment') {
      const ext = manifest.type === 'mdx' ? 'mdx' : 'vxjson';
      return join(this.context.absoluteContentRoot, 'fragments', manifest.collection, `${name}.${locale}.${ext}`);
    }
    if (manifest.kind === 'data') {
      return join(this.context.absoluteContentRoot, 'data', manifest.collection, `${name}.${locale}.json`);
    }
    if (manifest.kind === 'page' && pathname) {
      const path = this.pageFilePath(manifest, locale, pathname, at.mdxPageSource);
      if (path !== null) return path;
    }
    throw new Error(`Invalid manifest: ${JSON.stringify(manifest, null, 2)}`);
  }

  /**
   * Parse a file path back into its components for checking against the path index
   * Returns null if the path doesn't match expected patterns
   */
  parseFilePath(filePath: string): ContentPathLayout | null {
    // Files under a site's docs folder are its external kind:'page' + type:'mdx'
    // pages regardless of their position relative to absoluteContentRoot. Mirror the parsing
    // performed in parseFileHeaderWithRepair so both code paths agree on
    // the derived (pathname, locale) tuple.
    const folder = this.externalFolderFor(filePath);
    if (folder) return this.externalPageLayout(filePath, folder);

    // Everything under the primary content root shares ONE grammar with the
    // header parser and every other reader (content-path.ts) — including the
    // `index` -> parent-pathname rule this method used to skip. Missing it made
    // reindex look up `/index`, never find the entry the indexer had filed under
    // `/`, and leave a deleted index page in the index forever.
    const prefix = `${this.context.absoluteContentRoot}/`;
    return filePath.startsWith(prefix) ? parseContentPathLayout(filePath.slice(prefix.length)) : null;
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
      const data = this.mdxLocaleData(locale, buffer, content);
      if (!this.externalFolderFor(filePath) && this.parseFilePath(filePath)?.kind === 'page') {
        const history = takeDocumentHistory(data.meta);
        if (history) data.previousPathnames = history;
      }
      return data;
    }

    // Parse JSON data first to determine type
    const isDataFile = filePath.endsWith('.json');
    const data = isDataFile ? parseDataFile(content) : JSON.parse(content);

    // Handle JSON data separately - it uses a simple etag. A data file is one by its path: its type may be missing.
    if (isDataFile || data.type === 'json') {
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

  /**
   * Do not let a page's create or rename cross into another configured root or a reserved locale folder. Visual pages
   * are checked too: one written into a docs folder nested in the content root would not be read back.
   */
  pagePathnameRefusal(
    page: Pick<ContentIdentity, 'site' | 'collection' | 'type'>,
    source: LocalePathData['mdxPageSource'],
    pathname: string,
    locale: string,
  ): PathnameRefusal | null {
    const path = this.pageFilePath(page, locale, pathname, source);
    const owner = path ? this.externalFolderFor(path) : undefined;
    if (owner?.site !== (source === 'external' ? page.site : undefined)) {
      return {
        valid: false,
        reason: 'invalid_pathname',
        error: `Pathname ${pathname} would move the page into another content root.`,
      };
    }
    return owner ? checkMdxPagesPathname(pathname, locale, owner) : null;
  }

  private pageFilePath(
    manifest: Pick<ContentIdentity, 'site' | 'collection' | 'type'>,
    locale: string,
    pathname: string,
    source: LocalePathData['mdxPageSource'],
  ): string | null {
    // For pages, derive path from pathname
    const basePath = pathname.replace(/^\//, '').replace(/\/$/, '') || 'index';

    if (source === 'external') {
      const folder = manifest.site && this.context.externalPages.get(manifest.site);
      if (!folder) throw new Error(`Site ${manifest.site} has no external MDX pages folder.`);
      return locale === folder.defaultLocale
        ? join(folder.root, `${basePath}.mdx`)
        : join(folder.root, locale, `${basePath}.mdx`);
    }

    if (manifest.site) {
      const ext = manifest.type === 'mdx' ? 'mdx' : 'vxjson';
      return join(this.context.absoluteContentRoot, manifest.site, manifest.collection, `${basePath}.${locale}.${ext}`);
    }
    return null;
  }

  private async repairMdxFile(filePath: string, now: string): Promise<ReadRepair | null> {
    let needsWrite = false;
    // Read the full MDX file
    const content = await readFile(filePath, 'utf-8');
    const parsed = matter(content, FRONT_MATTER);

    // Check for missing fields
    if (!parsed.data.created) {
      parsed.data.created = now;
      needsWrite = true;
    }
    if (!parsed.data.modified) {
      parsed.data.modified = now;
      needsWrite = true;
    }

    if (needsWrite) {
      // The file's own front matter lines, its line ends and its body stay as written; only the added keys are new.
      // The body is the one gray-matter read: a rule in it can look like the end of the front matter to our own reader.
      const yaml = FRONT_MATTER.engines.yaml.stringify(parsed.data);
      const updatedContent = `${frontMatterBlock(content, yaml)}${parsed.content}`;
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
        content: { mdx: parsed.content.replace(/^(?:\r?\n)+/, '') },
        etag,
        created: parsed.data.created,
        modified: parsed.data.modified || now,
      };
    }

    // For MDX or no repair needed, return null
    return null;
  }

  private async repairVxjsonFile(filePath: string, now: string): Promise<ReadRepair | null> {
    let needsWrite = false;
    // Read the full JSON file
    const content = await readFile(filePath, 'utf-8');
    const data: VXJSONFile = JSON.parse(content);

    // Check for missing fields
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

  private externalFolderFor(filePath: string): ExternalPageFolder | undefined {
    let match: ExternalPageFolder | undefined;
    const primary = this.context.absoluteContentRoot;
    for (const folder of this.context.externalPages.values()) {
      if (
        filePath.startsWith(`${folder.root}/`) &&
        !(primary.startsWith(`${folder.root}/`) && filePath.startsWith(`${primary}/`)) &&
        (!match || folder.root.length > match.root.length)
      )
        match = folder;
    }
    return match;
  }

  private externalPageLayout(filePath: string, folder: ExternalPageFolder): ContentPathLayout | null {
    let locale: string;
    let pathname: string;
    const mdxRelativePath = filePath.slice(folder.root.length + 1);
    const mdxParts = mdxRelativePath.split('/');
    const mdxFilename = mdxParts[mdxParts.length - 1];

    const noLocaleMatch = mdxFilename.match(/^(.+)\.mdx$/);
    if (!noLocaleMatch) return null;
    mdxParts[mdxParts.length - 1] = noLocaleMatch[1];

    // A leading folder counts as a locale only when it's a configured
    // locale. A two-letter folder like `qa/` or `id/` is therefore
    // left in the slug, not silently classified as a language.
    if (mdxParts.length > 1 && folder.locales.has(mdxParts[0])) {
      locale = mdxParts[0];
      const slugParts = mdxParts.slice(1);
      pathname =
        slugParts[slugParts.length - 1] === 'index'
          ? `/${slugParts.slice(0, -1).join('/')}`
          : `/${slugParts.join('/')}`;
    } else {
      locale = folder.defaultLocale;
      pathname =
        mdxParts[mdxParts.length - 1] === 'index' ? `/${mdxParts.slice(0, -1).join('/')}` : `/${mdxParts.join('/')}`;
    }

    return { kind: 'page', site: folder.site, collection: 'pages', locale, pathname };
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
      const jsonData = parseDataFile(content);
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

    // Native MDX and Puck pages share the same locale-suffixed pathname layout.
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
    // The page repair has no place for a `data` key and would drop it. Data entries are .json files, repaired as they
    // are read, so any other file under data/ stays as its author wrote it.
    if (manifest.kind === 'data') {
      const message =
        'Data entries are .json files, so it is neither repaired nor indexed. Rename it to data/<collection>/<name>.<locale>.json.';
      console.warn(`Skipping ${filePath}: ${message}`);
      this.context.recordIndexProblem(filePath, 'unsupported-locale-path', message);
      return null;
    }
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
      filePath.endsWith('.json')
    ) {
      content = this.parseBufferedContent(filePath, buffer, bytesRead);

      // Calculate etags from the buffer (only use valid bytes)
      const validBuffer = buffer.subarray(0, bytesRead);
      const etag = this.headerEtag(filePath, validBuffer, parsedData);
      if (etag === null) {
        // Content field is not last or invalid JSON - repair immediately
        return await this.repairedHeader(header, manifest, localeVersion);
      }
      localeVersion.etag = etag;
    }

    // Return both for indexing
    return { manifest, locale, localeVersion, bytesRead, content };
  }
}
