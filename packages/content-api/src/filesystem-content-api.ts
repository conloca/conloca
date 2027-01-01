import { isUtf8 } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import matter from 'gray-matter';
import sortKeys from 'sort-keys';
import type { ContentAPI } from './content-api.interface.js';
import { filterContentWithIndexes } from './content-filters.js';
import { ContentIndex, duplicateIdMessage, type IndexProblem } from './content-index.js';
import {
  addLocaleRefusal,
  analyzeUpdateScope,
  buildLocaleVersion,
  buildPathnameHistory,
  checkAddLocale,
  checkEntryName,
  checkPagePathname,
  generateContentId,
  isContentPublished,
  pathnameRedirectRefusal,
  shouldUpdateModifiedTimestamp,
  UPDATE_SCOPE,
  updatePublishDates,
  validateAndPrepareMetadata,
  validateCreateContent,
} from './content-operations.js';
import { type ContentPathLayout, invalidLocaleMessage, isContentLocale } from './content-path.js';
import { applyMetaPatch, localesOf, mapSiteNames, nativeMetaRefusal, resolvePublishDate } from './content-utils.js';
import { Data } from './data.js';
import { calculateEtagsFromMdxBuffer, findMdxContentStartPosition, parseDualEtag } from './etag-utils.js';
import {
  type ExternalPageFolder,
  FileSystemContentReader,
  messageOf,
  textDecoder,
} from './filesystem-content-reader.js';
import { Fragments } from './fragments.js';
import { bodyGap, FRONT_MATTER, frontMatterBlock, frontMatterText, withBodyEnds } from './front-matter.js';
import { idFromPlace } from './header-parser.js';
import { createInstanceProvider } from './instance-provider.js';
import { serializeMdxWithFrontmatter } from './mdx-frontmatter.js';
import { valueAtAnchor } from './merge/apply.js';
import { changedAnchors, mergeContent } from './merge/merge-content.js';
import type { Field, MergeKind } from './merge/types.js';
import { mergeInputOf, VersionLog, versionLog } from './served-versions.js';
import { Site } from './site.js';
import type {
  AddLocaleInput,
  AddLocaleResult,
  BatchOperationResult,
  BatchResult,
  ContentAPIOptions,
  ContentData,
  ContentEntry,
  ContentManifest,
  ContentMeta,
  ContentProp,
  CreateContentInput,
  CreateResult,
  DeleteLocaleInput,
  DeleteResult,
  FindOptions,
  GetLocalizedOptions,
  GlobalFilters,
  JsonObject,
  JsonValue,
  LocaleFileData,
  LocalePathData,
  LocaleVersion,
  LocalizedEntry,
  LocalizedManifest,
  SitesConfig,
  UpdateLocaleInput,
  UpdateResult,
  VXJSONFile,
} from './types.js';
import { atomicWriteFile } from './utils/atomic-write.js';
import { ClobberStore } from './utils/clobber-store.js';
import {
  asideTargets,
  defaultLockDir,
  FileLockLostError,
  type FileLockOptions,
  FileLockTimeoutError,
  guardedRemove,
  guardedWrite,
  type HeldLock,
  lockPathFor,
  readOrNull,
  recoverAsides,
  sha1Hex,
  type WriteTestHooks,
  withFileLock,
  withFileLocks,
} from './utils/file-lock.js';
import {
  type LockedLocaleFile,
  lockedEtagRefusal,
  lockedPathsRefusal,
  reindexedRefusal,
} from './whole-content-delete.js';
import { xxh64 } from './xxhash.js';

interface PreparedContentAPI {
  contentRoot: string;
  sitesConfig: SitesConfig;
  contentIndex: ContentIndex;
}

interface ReindexResult {
  filesProcessed: number;
  filesSkipped: number;
  filesDeleted?: number;
  errors?: number;
  // Return manifests of updated locales (without content)
  updated: LocalizedManifest[];
  deleted?: Array<{ id: string; locale: string; kind: 'page' | 'fragment' | 'data' }>;
}

import { VXJSON } from './vxjson.js';

// Helper to ensure we have an Error object
function ensureError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}

/**
 * Why `filePath` could not be written, for the author: one sentence that names the file by its path in the project. The
 * full error, which may name a temporary file, goes to the log. An error that is not about writing the file stays as is.
 */
function writeFailure(filePath: string, cause: Error): Error {
  const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
  const locked = cause instanceof FileLockTimeoutError || cause instanceof FileLockLostError;
  if (code === undefined && !locked) return cause;
  console.error(`[Content API] Failed to write ${filePath}:`, cause);
  const file = relative(process.cwd(), filePath);
  if (locked) return new Error(`Another program is writing ${file}.`);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new Error(`Conloca is not allowed to write ${file}.`);
  }
  if (code === 'ENOSPC') return new Error(`The disk is too full to write ${file}.`);
  return new Error(`${file} could not be written (${code}).`);
}

/**
 * FileSystem-based Content API Implementation
 *
 * Stores content as files on disk in a git-friendly format:
 * - Pages: /{site}/pages/{filename}.{locale}.vxjson
 * - Fragments: /fragments/{collection}/{filename}.{locale}.{mdx|vxjson}
 *
 * ## Indexing
 *
 * Content is indexed at startup for performance. The index is cached per
 * content root path and cleared when the process restarts.
 *
 * ## Read-Repair
 *
 * Since files can be modified externally (git, editors), this implementation:
 *
 * 1. Repairs invalid VXJSON files (ensures "content" field is last)
 * 2. Adds missing dates (created, modified) to a file that has an id; one without is named by its path and only read
 * 3. Handles files added after initial indexing
 * 4. Updates the index when files are repaired or discovered
 *
 * ## Performance
 *
 * - Initial indexing reads only first 4KB of each file
 * - Full content is loaded on demand
 * - ETags are calculated using streaming for efficiency
 */
/**
 * Read and validate `<contentRoot>/sites.json`. Returns a safe default
 * (`{ sites: {}, globalLocales: ['en'] }`) when the file is missing or
 * has invalid structure, with a warning logged in each case.
 *
 * Exported standalone so the Astro integration (and any other tooling
 * that needs to inspect per-site config at startup time) can read the
 * config without spinning up a full content-api instance.
 */
export async function readSitesConfig(contentRoot: string): Promise<SitesConfig> {
  const absoluteContentRoot = resolve(contentRoot);
  const sitesPath = join(absoluteContentRoot, 'sites.json');
  let content: string;
  try {
    content = await readFile(sitesPath, 'utf-8');
  } catch {
    // A genuinely absent sites.json is a normal starting state.
    console.warn(`Warning: sites.json is missing at ${sitesPath}. Using empty configuration.`);
    return { sites: {}, globalLocales: ['en'] };
  }

  // Tolerating a malformed sites.json is deliberate ("Handle invalid sites.json gracefully"). What
  // was not deliberate is the diagnosis: this used to share the catch above
  // and report the file as MISSING, naming a path where it plainly sits,
  // while every page silently dropped out of every site. Say what is
  // actually wrong; the tolerance itself is unchanged.
  let parsed: SitesConfig;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    console.warn(
      `Warning: sites.json at ${sitesPath} is not valid JSON (${messageOf(error)}). ` +
        'Using empty configuration — every site will be empty until this is fixed.',
    );
    return { sites: {}, globalLocales: ['en'] };
  }
  // Validate the structure. `null` is valid JSON, so `parsed` itself needs
  // the null check before anything reads a property off it.
  if (!parsed?.sites || typeof parsed.sites !== 'object') {
    console.warn(
      `Warning: sites.json has invalid structure at ${sitesPath}. Expected 'sites' property. Using default configuration.`,
    );
    return { sites: {}, globalLocales: ['en'] };
  }
  if (!parsed.globalLocales || !Array.isArray(parsed.globalLocales)) {
    console.warn(`Warning: sites.json is missing 'globalLocales' array at ${sitesPath}. Using default global locales.`);
    warnUnreadableLocales(sitesPath, parsed.sites, []);
    return {
      sites: parsed.sites,
      globalLocales: ['en'],
    };
  }
  warnUnreadableLocales(sitesPath, parsed.sites, parsed.globalLocales);
  return parsed;
}

// One warning per sites.json and locale for the whole process: the file is
// read again by every content API created and every config reload.
const warnedLocales = new Set<string>();

/**
 * Warn about each locale sites.json declares that content file names cannot
 * carry: its pages can be neither created nor read, and nothing else says so
 * until a save is refused.
 */
function warnUnreadableLocales(sitesPath: string, sites: SitesConfig['sites'], globalLocales: unknown[]): void {
  const declared = [...globalLocales];
  for (const site of Object.values(sites)) {
    if (Array.isArray(site?.locales)) declared.push(...site.locales);
    declared.push(site?.defaultLocale);
  }
  for (const locale of declared) {
    const key = `${sitesPath}\0${locale}`;
    if (typeof locale !== 'string' || isContentLocale(locale) || warnedLocales.has(key)) continue;
    warnedLocales.add(key);
    console.warn(
      `Warning: sites.json at ${sitesPath} declares a locale no content file can carry, so its pages can be neither created nor read. ${invalidLocaleMessage(locale)}`,
    );
  }
}

export type { IndexProblem } from './content-index.js';

/** One locale file as read: its parsed data plus the exact text and bytes. */
type LocaleRead = LocaleFileData & { text: string; bytes: Uint8Array };

/** What updateLocalized writes over a read: the file text and what the index keeps of it. */
interface PreparedWrite {
  text: string;
  modified: string;
  newMeta: ContentMeta;
  newContent: ContentData;
  /** Names what the writer holds, when the text also has changes merged in that it was not shown. */
  writerEtag?: string;
}

/** One update request, resolved to its entry and target file. */
interface UpdateRequest {
  manifest: ContentManifest;
  localeVersion: LocaleVersion;
  locale: string;
  targetFilePath: string;
  data: UpdateLocaleInput['data'];
  pathname: string | undefined;
}

/** Whether `etag` is current for the parts `data` writes: data entries by the whole etag, others per dual part. */
function etagCovers(
  kind: ContentManifest['kind'],
  data: UpdateLocaleInput['data'],
  etag: string,
  currentEtag: string,
): boolean {
  if (kind === 'data') return etag === currentEtag;
  const sent = parseDualEtag(etag);
  const now = parseDualEtag(currentEtag);
  if (!sent || !now) return false;
  const scope = analyzeUpdateScope(data);
  if ((scope & UPDATE_SCOPE.META) !== 0 && sent.meta !== now.meta) return false;
  return !((scope & UPDATE_SCOPE.CONTENT) !== 0 && sent.content !== now.content);
}

/** A merged file in its on-disk form: MDX as merged, a data entry as sorted JSON, a page as VXJSON. */
function mergedFileText(filePath: string, value: JsonValue): string {
  if (typeof value === 'string') return value;
  if (!isFileRecord(value)) throw new TypeError('the merge did not produce a file object');
  if (filePath.endsWith('.json')) return JSON.stringify(sortKeys(value, { deep: true }), null, '\t');
  if (!isPageFile(value)) throw new TypeError('the merge did not produce a page file');
  return VXJSON.serialize(value);
}

function isFileRecord(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPageFile(value: JsonObject): value is JsonObject & VXJSONFile {
  return typeof value.id === 'string' && typeof value.type === 'string' && isFileRecord(value.meta);
}

/** How the merge engine reads a content file: MDX as text, everything else as JSON. */
function mergeKindOf(filePath: string): MergeKind {
  return filePath.endsWith('.mdx') ? 'mdx' : 'vxjson';
}

/** {@link ContentAPIOptions} plus the lock settings, the version log and the test-only seams of a write. */
export interface FileSystemContentAPIOptions extends ContentAPIOptions, WriteTestHooks {
  /** Where the per-file locks and the clobber store live; default `~/.cache/conloca/locks`. */
  lockDir?: string;
  /** A lock not refreshed for this long is taken over; default 10 s, at least 2 s. */
  lockStaleMs?: number;
  /** Default: the process-wide log; tests give each simulated process its own. */
  versionLog?: VersionLog;
  /** Test-only: runs in a read right before it repairs the file. */
  testBeforeRepair?: () => Promise<void>;
}

export class FileSystemContentAPI implements ContentAPI {
  private contentRoot: string;
  private absoluteContentRoot: string;
  private contentIndex: ContentIndex;
  private readonly fileReader: FileSystemContentReader;
  readonly sitesConfig: SitesConfig;
  readonly fragments: Fragments;
  readonly data: Data;
  private readonly sites: Record<string, Site>;

  private readonly externalPages = new Map<string, ExternalPageFolder>();
  private validateDocumentMdx?: ContentAPIOptions['validateDocumentMdx'];

  // Writes take a per-file lock shared with every process using the same lock dir (the CLI, the dev server).
  private lockDir = defaultLockDir();
  private lockStaleMs = 10_000;
  private writeHooks: WriteTestHooks = {};
  private mutationQueue: Promise<void> = Promise.resolve();

  /**
   * Serializes mutations on this instance so index validation, file I/O, and index updates
   * cannot interleave across concurrent calls (e.g. racing pathname claims or last-locale deletes).
   */
  private withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(fn, fn);
    this.mutationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  private testBeforeRepair?: () => Promise<void>;
  private log: VersionLog = versionLog();
  private clobbers: ClobberStore;

  // Getter for testing purposes
  get normalizedContentRoot(): string {
    return this.contentRoot;
  }

  private constructor(
    contentRoot: string,
    sitesConfig: SitesConfig,
    contentIndex: ContentIndex,
    mdxPagesOptions?: {
      root?: string;
      defaultLocale?: string;
      site?: string;
    },
    localeOptions?: {
      availableLocales?: string[];
      defaultLocale?: string;
    },
  ) {
    // Normalize contentRoot: remove ./ prefix for relative paths, keep absolute paths as-is
    if (contentRoot.startsWith('./')) {
      this.contentRoot = contentRoot.slice(2);
    } else if (contentRoot.startsWith('/')) {
      // Absolute path, keep as-is
      this.contentRoot = contentRoot;
    } else {
      // Already normalized relative path
      this.contentRoot = contentRoot;
    }

    // Store absolute path for file operations
    this.absoluteContentRoot = resolve(this.contentRoot);

    this.sitesConfig = sitesConfig;
    this.contentIndex = contentIndex;

    const names = Object.keys(sitesConfig.sites);
    const optionSite =
      mdxPagesOptions?.site ?? names.find((site) => sitesConfig.sites[site].mdxPages) ?? names[0] ?? 'default';
    for (const site of new Set([...names, optionSite])) {
      const config = sitesConfig.sites[site];
      const override = site === optionSite;
      const path = (override && mdxPagesOptions?.root) || config?.mdxPages;
      if (!path) continue;
      const defaultLocale =
        (override && (localeOptions?.defaultLocale ?? mdxPagesOptions?.defaultLocale)) ||
        config?.defaultLocale ||
        sitesConfig.globalLocales[0] ||
        'en';
      const locales = new Set(
        override && localeOptions?.availableLocales?.length
          ? localeOptions.availableLocales
          : [...sitesConfig.globalLocales, ...(config?.locales ?? [])],
      );
      locales.add(defaultLocale);
      const root = resolve(path);
      // The first site keeps a shared folder, as when only one site's mdxPages was read.
      const owner = [...this.externalPages.values()].find(
        (folder) => root === folder.root || root.startsWith(`${folder.root}/`) || folder.root.startsWith(`${root}/`),
      );
      if (owner) {
        console.warn(
          `Sites ${owner.site} and ${site} declare the same or a nested MDX pages folder (${root}): ${owner.site} keeps it and ${site}'s mdxPages is ignored.`,
        );
        continue;
      }
      this.externalPages.set(site, { site, root, defaultLocale, locales });
    }

    const readLog = () => this.log;
    this.fileReader = new FileSystemContentReader({
      absoluteContentRoot: this.absoluteContentRoot,
      externalPages: this.externalPages,
      contentIndex: this.contentIndex,
      get log() {
        return readLog();
      },
      recordIndexProblem: (path, reason, message) => this.recordIndexProblem(path, reason, message),
      moveLocked: (from, to) => this.moveLocked(from, to),
      writeRepairIfUnchanged: (path, before, after) => this.writeRepairIfUnchanged(path, before, after),
    });

    // Initialize fragments
    this.fragments = new Fragments(this, this.contentIndex.getFragmentIndex());

    // Initialize data
    this.data = new Data(this, this.contentIndex.getDataIndex());

    // Initialize all sites
    this.sites = mapSiteNames(sitesConfig, (siteName) => {
      const siteIndex = this.contentIndex.getSiteIndex(siteName);
      if (!siteIndex) {
        throw new Error(`Site index not found for ${siteName}`);
      }
      return new Site(siteName, this, siteIndex);
    });

    this.clobbers = new ClobberStore(this.lockDir, this.absoluteContentRoot);
  }

  static async create(options: FileSystemContentAPIOptions): Promise<FileSystemContentAPI> {
    return FileSystemContentAPI.createPrepared(options, await FileSystemContentAPI.prepare(options));
  }

  /** Reuse a populated instance within one owner, while resolving current configuration on each request. */
  static createProvider(options: FileSystemContentAPIOptions): () => Promise<FileSystemContentAPI> {
    const ownedOptions = {
      ...options,
      availableLocales: options.availableLocales ? [...options.availableLocales] : undefined,
    };
    return createInstanceProvider({
      prepare: async () => {
        const configuration = await FileSystemContentAPI.prepare(ownedOptions);
        return {
          key: JSON.stringify(configuration.sitesConfig),
          identity: configuration.contentIndex,
          configuration,
        };
      },
      create: (configuration) => FileSystemContentAPI.createPrepared(ownedOptions, configuration),
      retain: (api) => api.contentIndex.entryCount > 0,
    });
  }

  private static async prepare(options: FileSystemContentAPIOptions): Promise<PreparedContentAPI> {
    // Keep contentRoot as provided (will be normalized in constructor)
    const contentRoot = options.contentRoot;

    // Load sites config (canonical home for per-site fields including mdxPages).
    let sitesConfig = await readSitesConfig(contentRoot);

    // Apply the top-level locales option as the authoritative source.
    // We expand sitesConfig so that the FragmentIndex (which keys on
    // globalLocales) and the resolved SiteIndex (which keys on the
    // site's locales array) both have slots for every option-declared
    // locale. Without this, the parser would correctly identify a file's
    // locale but `addContent` would crash on a missing index bucket.
    // We preserve the resolved site's existing `mdxPages`, `domains` and
    // `base` through the rewrite so the locale-override doesn't clobber the
    // per-site content config.
    if (options.availableLocales && options.availableLocales.length > 0) {
      const optionDefaultLocale = options.defaultLocale ?? options.availableLocales[0];
      const optionSite = options.mdxPagesSite ?? Object.keys(sitesConfig.sites)[0] ?? 'default';
      const existingSite = sitesConfig.sites[optionSite];
      sitesConfig = {
        sites: {
          ...sitesConfig.sites,
          [optionSite]: {
            locales: options.availableLocales,
            defaultLocale: optionDefaultLocale,
            ...(existingSite?.domains && { domains: existingSite.domains }),
            ...(existingSite?.base && { base: existingSite.base }),
            ...(existingSite?.mdxPages && { mdxPages: existingSite.mdxPages }),
          },
        },
        globalLocales: Array.from(new Set([...sitesConfig.globalLocales, ...options.availableLocales])),
      };
    }

    // Get cached content index or create new one
    // Use the normalized contentRoot for cache key
    const normalizedContentRoot = contentRoot.startsWith('./') ? contentRoot.slice(2) : contentRoot;
    const contentIndex = await ContentIndex.getCachedOrCreate(normalizedContentRoot, sitesConfig);

    return { contentRoot, sitesConfig, contentIndex };
  }

  private static async createPrepared(
    options: FileSystemContentAPIOptions,
    { contentRoot, sitesConfig, contentIndex }: PreparedContentAPI,
  ): Promise<FileSystemContentAPI> {
    // General create() always constructs a new instance; only an explicit provider retains one.
    const api = new FileSystemContentAPI(
      contentRoot,
      sitesConfig,
      contentIndex,
      {
        root: options.mdxPagesRoot,
        defaultLocale: options.mdxPagesDefaultLocale,
        site: options.mdxPagesSite,
      },
      {
        availableLocales: options.availableLocales,
        defaultLocale: options.defaultLocale,
      },
    );

    if (options.lockDir) {
      api.lockDir = options.lockDir;
      api.clobbers = new ClobberStore(options.lockDir, api.absoluteContentRoot);
    }
    if (options.lockStaleMs) api.lockStaleMs = options.lockStaleMs;
    if (options.versionLog) api.log = options.versionLog;
    api.validateDocumentMdx = options.validateDocumentMdx;
    api.testBeforeRepair = options.testBeforeRepair;
    const {
      testBeforeWrite,
      testBeforeRename,
      testAfterLink,
      testBeforeFinalLink,
      testBeforeFinalRename,
      testAfterReplacedRead,
      testLink,
    } = options;
    api.writeHooks = {
      testBeforeWrite,
      testBeforeRename,
      testAfterLink,
      testBeforeFinalLink,
      testBeforeFinalRename,
      testAfterReplacedRead,
      testLink,
    };

    // Index all content files (only if index is empty).
    //
    // FileSystemContentAPI continues to hydrate via parseFileHeaderWithRepair
    // (legacy path), which performs read-repair side effects on disk (renaming
    // missing-locale files, rewriting non-canonical VXJSON, adding missing
    // created/modified). ContentIndex.indexAll(backend) is the newer,
    // backend-agnostic hydration path for content that is not on disk;
    // FileSystemContentAPI's behavior must stay identical, so this call site
    // keeps the legacy path until the repair side effects move behind a backend.
    if (contentIndex.entryCount === 0) {
      await api.fileReader.indexAllContent();
    }

    return api;
  }

  /**
   * Record a file the indexer could not read. Signature matches the `onError`
   * callback of ContentIndex.indexAll so it can be handed over unchanged when
   * this class migrates off the legacy repair-on-read hydration path. The
   * problems live on the index itself, not on this instance: the index is
   * cached per content root, and a later instance over the same root reuses it
   * without re-indexing, so instance-local problems would vanish.
   */
  private recordIndexProblem(path: string, reason: string, message: string): void {
    this.contentIndex.recordProblem(path, reason, message);
  }

  /**
   * Files the indexer could not read. They are absent from listAllContent(),
   * so any caller that treats that list as complete — `conloca doctor`, most
   * of all — must consult this to avoid reporting success over broken content.
   */
  getIndexProblems(): readonly IndexProblem[] {
    return this.contentIndex.getProblems();
  }

  /**
   * Clear all caches - useful for testing
   */
  static clearCaches(): void {
    ContentIndex.clearCache();
    // TODO: CanvasIndex.clearCache() when implemented
  }

  private lockOptions(): FileLockOptions {
    return { lockDir: this.lockDir, staleMs: this.lockStaleMs };
  }

  /** The etag a read serves for these bytes of `filePath`. */
  private etagOf(filePath: string, bytes: Uint8Array): string {
    if (filePath.endsWith('.mdx')) {
      const etags = calculateEtagsFromMdxBuffer(bytes, findMdxContentStartPosition(bytes));
      return `${etags.metaEtag}.${etags.contentEtag}`;
    }
    if (filePath.endsWith('.json')) return VXJSON.calculateSimpleEtag(bytes);
    const etags = VXJSON.calculateETags(bytes);
    if (!etags.success) return VXJSON.calculateSimpleEtag(bytes);
    return etags.contentEtag ? `${etags.metaEtag}.${etags.contentEtag}` : etags.metaEtag;
  }

  /** Keeps a version a write replaced unread, for its writer's lost-write check and the editor's Restore. */
  private async recordClobber(
    id: string,
    locale: string,
    filePath: string,
    bytes: Uint8Array,
    baseText: string,
  ): Promise<void> {
    const etag = this.etagOf(filePath, bytes);
    this.log.markClobbered(filePath, etag);
    await this.clobbers.record({ id, locale, filePath, etag, baseText, text: textDecoder.decode(bytes) });
  }

  /** Resolves at once unless a save holds the file; after a wait that ran out, the file is read as it is. */
  private async runningSaveEnded(filePath: string): Promise<void> {
    if (!existsSync(lockPathFor(filePath, this.lockDir))) return;
    await withFileLock(filePath, () => Promise.resolve(), this.lockOptions()).catch(() => {});
  }

  /** Settles the asides a crashed writer left beside `target`; the caller holds its lock. */
  private recoverUnderLock(target: string, id: string, locale: string, names?: string[]): Promise<void> {
    return recoverAsides(
      target,
      (aside, current) => this.recordClobber(id, locale, target, aside, current ? textDecoder.decode(current) : ''),
      names,
    );
  }

  /** The scan's part of crash recovery: settles every leftover aside in the folders of `files` whose lock is free. */
  private async recoverLeftoverAsides(files: string[]): Promise<void> {
    const dirs = new Set(files.map((file) => dirname(file)));
    await Promise.all(
      Array.from(dirs, async (dir) => {
        const names = await readdir(dir).catch((): string[] => []);
        await Promise.all(
          Array.from(asideTargets(dir, names), (target) =>
            withFileLock(
              target,
              async () => {
                const owner = await this.ownerOf(target);
                // An aside of a file the index cannot place stays for a later run rather than be dropped unrecorded.
                if (owner) await this.recoverUnderLock(target, owner.id, owner.locale, names);
              },
              { ...this.lockOptions(), wait: false },
            ).catch(() => {}),
          ),
        );
      }),
    );
  }

  /** The id of the file at `filePath`, and whether it only comes from its path; null for one that cannot be read. */
  private async fileIdOf(filePath: string): Promise<{ id: string; idFromPath: boolean } | null> {
    try {
      const text = textDecoder.decode(await readFile(filePath));
      const fileId: unknown = filePath.endsWith('.mdx') ? matter(text, FRONT_MATTER).data.id : JSON.parse(text).id;
      if (fileId) return typeof fileId === 'string' ? { id: fileId, idFromPath: false } : null;
      const layout = this.parseFilePath(filePath);
      return layout && { id: idFromPlace(layout), idFromPath: true };
    } catch {
      return null;
    }
  }

  /** The indexed entry and locale whose file is `filePath`, by the file's id. */
  private async ownerOf(filePath: string): Promise<{ id: string; locale: string } | null> {
    const file = await this.fileIdOf(filePath);
    const manifest = file && this.contentIndex.getManifest(file.id);
    if (!manifest) return null;
    const localeVersion = Array.from(localesOf(manifest)).find(
      (lv) => this.fileReader.getFilePath(manifest, lv) === filePath,
    );
    return localeVersion ? { id: manifest.id, locale: localeVersion.locale } : null;
  }

  /** The indexed entry that holds the file at `filePath`, whatever id the file has now. */
  private entryAt(filePath: string): ContentManifest | null {
    const at = this.parseFilePath(filePath);
    if (!at) return null;
    let manifest: ContentManifest | null = null;
    if (at.kind === 'fragment' && at.name) {
      manifest = this.contentIndex.getFragmentByName(at.collection, at.name, at.locale);
    } else if (at.kind === 'data' && at.name) {
      manifest = this.contentIndex.getDataByName(at.collection, at.name, at.locale);
    } else if (at.kind === 'page' && at.site && at.pathname) {
      manifest = this.contentIndex.getByPathname(at.site, at.pathname, at.locale);
    }
    // A name finds an entry when any of its locales has it. A save that renames one locale
    // writes its new file and then deletes the old one, whose name the other locales still
    // carry: only a locale whose own name is the file's is at it.
    const version = manifest?.locales[at.locale];
    return manifest && version && this.fileReader.getFilePath(manifest, version) === filePath ? manifest : null;
  }

  /** A repair found while reading: written only if the lock is free at once and the file is still as read. */
  private async writeRepairIfUnchanged(filePath: string, readText: string, repaired: string): Promise<void> {
    await this.testBeforeRepair?.();
    await withFileLock(
      filePath,
      async (lock) => {
        if ((await readFile(filePath, 'utf8')) !== readText) return;
        await lock.assertHeld();
        await atomicWriteFile(filePath, repaired);
      },
      { ...this.lockOptions(), wait: false },
    ).catch(() => {});
  }

  /** Renames under both files' locks; false when `to` already exists. */
  private moveLocked(from: string, to: string): Promise<boolean> {
    return withFileLocks(
      [from, to],
      async (lock) => {
        if (
          await access(to).then(
            () => true,
            () => false,
          )
        )
          return false;
        await lock.assertHeld();
        await rename(from, to);
        return true;
      },
      this.lockOptions(),
    );
  }

  /** Writes a new file under its lock; false when a file appeared at that path meanwhile. */
  private createFile(filePath: string, text: string, id: string, locale: string): Promise<boolean> {
    return withFileLock(
      filePath,
      async (lock) => {
        const written = await guardedWrite({
          lock,
          target: filePath,
          text,
          startBytes: null,
          hooks: this.writeHooks,
          onClobber: (bytes) => this.recordClobber(id, locale, filePath, bytes, ''),
        });
        return written.kind === 'written';
      },
      this.lockOptions(),
    );
  }

  /** Logs a successful write: its text, and the values it changed, so its writer can later tell it was lost. */
  private markOwnWrite(
    filePath: string,
    base: { etag: string; text: string },
    writtenText: string,
    etag: string,
    { log = this.log, writerEtag }: { log?: VersionLog; writerEtag?: string } = {},
  ): void {
    const kind = mergeKindOf(filePath);
    let values: Record<string, Field> = {};
    try {
      const baseDoc = mergeInputOf(kind, base.text);
      const next = mergeInputOf(kind, writtenText);
      values = Object.fromEntries(
        changedAnchors({ kind, base: baseDoc, next }).map((anchor) => {
          const found = valueAtAnchor({ kind, doc: next, anchor, base: baseDoc });
          return [anchor, found.found ? found.value : undefined];
        }),
      );
    } catch {
      // A file the merge engine cannot read is checked by its bytes alone.
    }
    log.remember(filePath, base.etag, base.text);
    log.remember(filePath, etag, writtenText);
    log.markOwnWrite(filePath, { etag, writerEtag, hash: sha1Hex(writtenText), baseEtag: base.etag, values });
  }

  /**
   * Whether a write whose lock was taken over is in the file, once the writer that took it is done: it may have merged
   * the write in or replaced it. Judged with a log of its own, as ours may hold that writer's last write.
   */
  private async survivedTakeover(
    filePath: string,
    base: { etag: string; text: string },
    writtenText: string,
    etag: string,
  ): Promise<boolean> {
    const log = new VersionLog();
    this.markOwnWrite(filePath, base, writtenText, etag, { log });
    const text = await withFileLock(filePath, () => readFile(filePath, 'utf8'), this.lockOptions());
    return !log.checkOwnWrite(filePath, etag, text, mergeKindOf(filePath)).lost;
  }

  /** A locale file's text as a write sends it: metadata plus content, without the server-owned fields. */
  private writerDataOf(filePath: string, text: string): UpdateLocaleInput['data'] {
    try {
      if (filePath.endsWith('.mdx')) {
        const { data: frontmatter, content: body } = matter(text, FRONT_MATTER);
        const { id: _id, created: _c, modified: _m, publishAt: _p, unpublishAt: _u, name: _n, ...meta } = frontmatter;
        return { meta, content: { mdx: body.replace(/^\n+/, '') } };
      }
      const file = JSON.parse(text);
      return filePath.endsWith('.json') || file.type === 'json'
        ? { meta: file.meta ?? {}, content: { data: file.data ?? {} } }
        : { meta: file.meta ?? {}, content: file.content ?? {} };
    } catch {
      return {};
    }
  }

  async getClobbered(
    id: string,
    locale: string,
    etag: string,
  ): Promise<{ base: UpdateLocaleInput['data']; saved: UpdateLocaleInput['data'] } | null> {
    const record = await this.clobbers.get(id, locale, etag);
    if (!record) return null;
    return {
      base: this.writerDataOf(record.filePath, record.baseText),
      saved: this.writerDataOf(record.filePath, record.text),
    };
  }

  async dismissClobbered(id: string, locale: string, etag: string): Promise<void> {
    await this.clobbers.dismiss(id, locale, etag);
  }

  /**
   * Whether this process's write `etag` survived: its bytes are on disk, or every value it changed is (a later write
   * merged it in), and no lock takeover replaced it. Called after the lock is released, as a CLI write's last step.
   */
  async verifyOwnWrite(id: string, locale: string, etag: string): Promise<{ survived: boolean }> {
    const manifest = this.contentIndex.getManifest(id);
    const localeVersion = manifest?.locales[locale];
    if (!manifest || !localeVersion) return { survived: false };
    const filePath = this.fileReader.getFilePath(manifest, localeVersion);
    const text = await readFile(filePath, 'utf8').catch(() => null);
    if (text === null) return { survived: false };
    const check = this.log.checkOwnWrite(filePath, etag, text, mergeKindOf(filePath));
    const onDisk = this.log.ownWriteHeldAs(filePath, etag) ?? etag;
    return { survived: !check.lost && !(await this.clobbers.has(id, locale, onDisk)) };
  }

  /**
   * Whether `filePath` holds the version this process last wrote there, or is gone by this process's own delete, so
   * the watcher can tell the editor's own change from a foreign one. Synchronous, as a file-watcher callback needs.
   */
  isOwnWriteFile(filePath: string): boolean {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(filePath);
    } catch {
      return this.log.isOwnDelete(filePath, false);
    }
    this.log.isOwnDelete(filePath, true);
    const own = this.log.ownEtag(filePath);
    return own !== undefined && this.etagOf(filePath, bytes) === own;
  }

  /** No publish date means live on disk; a future date must be safe before its scheduled publication. */
  private async documentRefusal(site: string, mdx: string, unpublishAt?: string | null | false) {
    if (!isContentPublished({ unpublishAt: unpublishAt || undefined })) return undefined;
    const message = this.validateDocumentMdx
      ? await this.validateDocumentMdx(mdx, site).catch(
          (cause: unknown) => `Cannot validate the document for site ${site}: ${messageOf(cause)}`,
        )
      : `Cannot publish this document without the MDX validator for site ${site}. Configure validateDocumentMdx or save it unpublished.`;
    if (message) return { success: false, reason: 'invalid_document' as const, error: new Error(message) };
    return undefined;
  }

  /**
   * Parse a file path back into its components for checking against the path index
   * Returns null if the path doesn't match expected patterns
   */
  parseFilePath(filePath: string): ContentPathLayout | null {
    return this.fileReader.parseFilePath(filePath);
  }

  /** A file added after indexing may be read before the watcher reports it. */
  private async discoverManifest(id: string): Promise<ContentManifest | null> {
    await this.reindex();
    return this.contentIndex.getManifest(id);
  }

  async getContent(id: string): Promise<ContentEntry | null> {
    const manifest = this.contentIndex.getManifest(id) ?? (await this.discoverManifest(id));
    if (!manifest) {
      return null;
    }

    // Read all locale files in parallel
    const readPromises = Array.from(localesOf(manifest)).map(async (localeVersion) => {
      const filePath = this.fileReader.getFilePath(manifest, localeVersion);
      const content = await this.fileReader.readLocaleFile(filePath, localeVersion.locale);
      return { localeVersion, content };
    });

    const results = await Promise.all(readPromises);

    // Build locales with content
    const locales: Record<string, LocaleVersion & ContentProp> = {};
    for (const { localeVersion, content } of results) {
      if (content) {
        locales[localeVersion.locale] = {
          ...localeVersion,
          etag: content.etag, // Use fresh etag from file, not stale manifest etag
          content: content.content,
        };
      }
    }

    return {
      id: manifest.id,
      site: manifest.site,
      collection: manifest.collection,
      type: manifest.type,
      kind: manifest.kind,
      locales,
    };
  }

  async getLocalized(id: string, locale: string, options: GetLocalizedOptions = {}): Promise<LocalizedEntry | null> {
    const manifest = this.contentIndex.getManifest(id) ?? (await this.discoverManifest(id));
    if (!manifest) {
      return null;
    }

    // Check if this locale exists
    const localeVersion = manifest.locales[locale];
    if (!localeVersion) {
      return null;
    }

    // Read the locale-specific file
    const filePath = this.fileReader.getFilePath(manifest, localeVersion);
    const localeData = await this.fileReader.readLocaleFile(filePath, locale);
    if (!localeData) {
      return null;
    }

    // Build LocalizedEntry
    const entry: LocalizedEntry = {
      id: manifest.id,
      site: manifest.site,
      collection: manifest.collection,
      type: manifest.type,
      kind: manifest.kind,
      localized: {
        ...localeVersion,
        etag: localeData.etag, // Use fresh etag from file, not stale manifest etag
        content: localeData.content,
      },
    };
    if (options.ownWrite) {
      const lost = await this.lostOwnWrite(manifest.id, locale, filePath, options.ownWrite, localeData.text);
      if (lost) {
        console.warn(`[content-api] the save ${lost.etag} to ${filePath} was overwritten by another writer`);
        entry.lostWrite = lost;
        this.log.forgetOwnWrite(filePath, lost.etag);
      }
    }
    if (options.editor) {
      const clobbered = await this.clobbers.list(manifest.id, locale);
      if (clobbered.length > 0) entry.clobbered = clobbered;
    }
    return entry;
  }

  /**
   * The armed own write `etag` to `filePath` when it was lost: replaced by `text` that holds neither its bytes nor
   * its values, or recorded as clobbered by any process sharing the lock dir.
   */
  private async lostOwnWrite(
    id: string,
    locale: string,
    filePath: string,
    etag: string,
    text: string,
  ): Promise<{ etag: string; baseEtag: string } | null> {
    const onDisk = this.log.ownWriteHeldAs(filePath, etag);
    if (onDisk === undefined) return null;
    if (await this.clobbers.has(id, locale, onDisk)) this.log.markClobbered(filePath, onDisk);
    const check = this.log.checkOwnWrite(filePath, etag, text, mergeKindOf(filePath));
    return check.lost ? { etag: check.etag, baseEtag: check.baseEtag } : null;
  }

  async createContent(data: CreateContentInput): Promise<CreateResult> {
    return this.withMutationLock(() => this.createContentSerialized(data));
  }

  private async createContentSerialized(data: CreateContentInput): Promise<CreateResult> {
    // Use shared validation
    const validation = validateCreateContent(data, this.sites, this.fragments, this.data);
    if (!validation.valid) {
      return {
        success: false,
        reason: validation.reason,
        error: validation.error ? new Error(validation.error) : undefined,
        existingId: validation.existingId,
        field: validation.field,
      };
    }

    const external = data.site && this.externalPages.has(data.site);
    const mdxPageSource =
      data.kind === 'page' && data.type === 'mdx'
        ? (data.mdxPageSource ?? (external ? 'external' : 'native'))
        : undefined;
    if (mdxPageSource === 'native') {
      const invalid = nativeMetaRefusal(data.meta);
      if (invalid) return invalid;
    }
    if (mdxPageSource === 'external' && !external) {
      return {
        success: false,
        reason: 'invalid_mdx_page_source',
        field: 'mdxPageSource',
        error: new Error(`Site ${data.site} has no external MDX pages folder.`),
      };
    }
    if (data.kind === 'page') {
      for (const [locale, localeData] of Object.entries(data.locales)) {
        if (mdxPageSource === 'native' && data.site) {
          const reserved = nativeMetaRefusal(localeData.meta);
          if (reserved) return reserved;
          // oxlint-disable-next-line no-await-in-loop -- reject all bad languages before writing any.
          const invalid = await this.documentRefusal(data.site, localeData.content.mdx ?? '', localeData.unpublishAt);
          if (invalid) return invalid;
        }
        const refused = this.fileReader.pagePathnameRefusal(data, mdxPageSource, localeData.pathname ?? '', locale);
        if (refused) {
          return { success: false, reason: refused.reason, error: new Error(refused.error), field: 'pathname' };
        }
      }
    }

    const id = generateContentId();
    const now = data.created || new Date().toISOString();

    try {
      // Build the manifest with all locales
      const manifest: ContentManifest = {
        id,
        type: data.type,
        kind: data.kind,
        site: data.site,
        collection: data.collection,
        locales: {},
      };

      // Create files for each locale
      for (const [locale, localeData] of Object.entries(data.locales)) {
        const content = localeData.content;

        // Build metadata with required title
        const title = localeData.meta?.title || data.meta?.title;
        if (!title) {
          return {
            success: false,
            reason: 'write_error',
            error: new Error('Title is required in metadata'),
          };
        }

        // Build complete metadata
        const meta: ContentMeta = {
          title,
          ...data.meta,
          ...localeData.meta,
        };

        const at = { locale, name: data.name, pathname: localeData.pathname, mdxPageSource };
        // oxlint-disable-next-line no-await-in-loop -- locales are written one at a time so a failed write stops the rest.
        const localeVersion = await this.writeNewLocale(manifest, at, {
          meta,
          content,
          now,
          publishAt:
            localeData.publishAt && typeof localeData.publishAt === 'string' ? localeData.publishAt : undefined,
          unpublishAt:
            localeData.unpublishAt && typeof localeData.unpublishAt === 'string' ? localeData.unpublishAt : undefined,
        });
        if (!localeVersion) {
          const filePath = this.fileReader.getFilePath(manifest, at);
          return { success: false, reason: 'already_exists', error: new Error(`${filePath} already exists`) };
        }

        // Add locale to manifest
        manifest.locales[locale] = localeVersion;
      }

      // The first locale's tag, as the in-memory API returns, so the creator can save its next edit against it.
      return { success: true, id, etag: localesOf(manifest).next().value?.etag };
    } catch (error) {
      return {
        success: false,
        reason: 'write_error',
        error: ensureError(error),
      };
    }
  }

  /**
   * Writes a locale of `manifest` to a new file where a create puts it, indexes it and returns its version;
   * null when a file is already there, which is left as it is.
   */
  private async writeNewLocale(
    manifest: ContentManifest,
    at: LocalePathData,
    file: { meta: ContentMeta; content: ContentData; now: string; publishAt?: string; unpublishAt?: string },
  ): Promise<LocaleVersion | null> {
    const { id, type } = manifest;
    const { meta, content, now, publishAt, unpublishAt } = file;
    const fileData: VXJSONFile = { id, type, created: now, modified: now, publishAt, unpublishAt, meta, content };

    // Use the proper getFilePath method
    const filePath = this.fileReader.getFilePath(manifest, at);

    // Ensure directory exists
    await mkdir(dirname(filePath), { recursive: true });

    // Write file and calculate etag from the serialized content
    let etag: string;
    let fileText: string;

    if (type === 'mdx') {
      // Write MDX with frontmatter - flatten metadata fields
      const frontmatterData = {
        id,
        created: now,
        modified: now,
        ...(publishAt && { publishAt }),
        ...(unpublishAt && { unpublishAt }),
        ...meta, // Spread metadata fields directly, not nested
      };

      const mdxContent = serializeMdxWithFrontmatter(frontmatterData, content.mdx || '');
      fileText = mdxContent;

      // For MDX, calculate etags from the serialized content
      const mdxBuffer = new TextEncoder().encode(mdxContent);
      // For MDX, all frontmatter is metadata, content starts after ---
      const contentStartMarker = new TextEncoder().encode('---\n\n');
      let contentPos = -1;
      for (let i = 0; i <= mdxBuffer.length - contentStartMarker.length; i++) {
        let match = true;
        for (let j = 0; j < contentStartMarker.length; j++) {
          if (mdxBuffer[i + j] !== contentStartMarker[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          contentPos = i + contentStartMarker.length;
          break;
        }
      }
      const etags = calculateEtagsFromMdxBuffer(mdxBuffer, contentPos);
      etag = `${etags.metaEtag}.${etags.contentEtag}`;
    } else if (type === 'json') {
      // Data files use "data" field instead of "content"
      const dataFileContent = {
        id,
        type: 'json',
        created: now,
        modified: now,
        ...(publishAt && { publishAt }),
        ...(unpublishAt && { unpublishAt }),
        meta,
        data: content.data || {},
      };

      const jsonContent = JSON.stringify(sortKeys(dataFileContent, { deep: true }), null, '\t');
      fileText = jsonContent;

      // For data files, use simple etag (hash entire buffer)
      const jsonBuffer = new TextEncoder().encode(jsonContent);
      etag = VXJSON.calculateSimpleEtag(jsonBuffer);
    } else {
      // VXJSON for pages (puck)
      const jsonContent = VXJSON.serialize(fileData);
      const jsonBuffer = new TextEncoder().encode(jsonContent);

      // Calculate etags from the buffer
      const etagResult = VXJSON.calculateETags(jsonBuffer);

      if (!etagResult.success) {
        throw new Error(`Invalid VXJSON format when creating content: ${etagResult.error}`);
      }

      etag = etagResult.contentEtag ? `${etagResult.metaEtag}.${etagResult.contentEtag}` : etagResult.metaEtag;

      fileText = jsonContent;
    }

    if (!(await this.createFile(filePath, fileText, id, at.locale))) return null;
    const createdEtag = this.etagOf(filePath, new TextEncoder().encode(fileText));
    this.markOwnWrite(filePath, { etag: createdEtag, text: fileText }, fileText, createdEtag);

    // Build locale manifest using shared function
    const localeVersion = buildLocaleVersion({
      ...at,
      etag,
      created: now,
      modified: now,
      meta,
      kind: manifest.kind,
      publishAt,
      unpublishAt,
    });
    // Before the next locale is written, so a reindex finds this one and can follow its file. A file moved or deleted
    // since the write is left to the reindex that reports it: indexing it here would put its old address back.
    if (existsSync(filePath)) this.contentIndex.addContent(manifest, localeVersion, content);
    return localeVersion;
  }

  async addLocale(input: AddLocaleInput): Promise<AddLocaleResult> {
    return this.withMutationLock(() => this.addLocaleSerialized(input));
  }

  private async addLocaleSerialized(input: AddLocaleInput): Promise<AddLocaleResult> {
    const { id, locale, content } = input;
    const manifest = this.contentIndex.getManifest(id);
    if (!manifest) return { success: false, reason: 'not_found' };
    const checked = checkAddLocale(manifest, input, this.sites);
    if (!checked.valid) return addLocaleRefusal(checked);
    const { meta, at } = checked;
    // A new language's file must stay in the page's own root and fit there, as a create's must.
    const misplaced =
      at.pathname === undefined
        ? null
        : this.fileReader.pagePathnameRefusal(manifest, at.mdxPageSource, at.pathname, locale);
    if (misplaced) return addLocaleRefusal(misplaced);
    if (at.mdxPageSource === 'native' && manifest.site) {
      const reserved = nativeMetaRefusal(input.meta);
      if (reserved) return reserved;
      const invalid = await this.documentRefusal(manifest.site, content.mdx ?? '');
      if (invalid) return invalid;
    }

    try {
      const now = new Date().toISOString();
      const localeVersion = await this.writeNewLocale(manifest, at, { meta, content, now });
      if (!localeVersion) {
        const filePath = this.fileReader.getFilePath(manifest, at);
        return { success: false, reason: 'locale_exists', error: new Error(`${filePath} already exists`) };
      }
      return { success: true, id, etag: localeVersion.etag };
    } catch (error) {
      return { success: false, reason: 'write_error', error: ensureError(error) };
    }
  }

  async updateLocalized(input: UpdateLocaleInput): Promise<UpdateResult> {
    return this.withMutationLock(() => this.updateLocalizedSerialized(input));
  }

  private async updateLocalizedSerialized(input: UpdateLocaleInput): Promise<UpdateResult> {
    const { id, locale, data } = input;

    // Get the manifest
    const manifest = this.contentIndex.getManifest(id);
    if (!manifest) {
      return {
        success: false,
        reason: 'not_found',
      };
    }

    // Get the specific locale manifest
    const localeVersion = manifest.locales[locale];
    if (!localeVersion) {
      return {
        success: false,
        reason: 'not_found',
      };
    }

    if (localeVersion.mdxPageSource === 'native' && data.meta) {
      const invalid = nativeMetaRefusal(data.meta);
      if (invalid) return invalid;
    }
    const filePath = this.fileReader.getFilePath(manifest, localeVersion);

    // A page's new path is tidied, and refused when it is malformed or another page has it, as a
    // create's is; the tidied form names the file and keys the page in the site index. An unchanged
    // path is left alone, so a page keeps a path from before the checks.
    let pathname = data.pathname;
    if (pathname !== undefined && pathname !== localeVersion.pathname && manifest.kind === 'page') {
      // Own-key only: the manifest's site name comes from the on-disk layout
      // and is never checked against the configured sites, so an inherited key
      // would reach the calls below.
      const site = manifest.site && Object.hasOwn(this.sites, manifest.site) ? this.sites[manifest.site] : undefined;
      const checked = checkPagePathname(site, pathname, locale, id);
      if (!checked.valid) {
        return { success: false, reason: checked.reason, error: new Error(checked.error) };
      }
      const redirected = pathnameRedirectRefusal(site, checked.pathname, locale, id);
      if (redirected) return redirected;
      const refused = this.fileReader.pagePathnameRefusal(
        manifest,
        localeVersion.mdxPageSource,
        checked.pathname,
        locale,
      );
      if (refused) {
        return { success: false, reason: refused.reason, error: new Error(refused.error) };
      }
      pathname = checked.pathname;
    }

    // A new fragment or data name passes the create's checks. An unchanged name is left alone, so
    // an entry keeps a name from before the checks.
    if (
      data.name !== undefined &&
      data.name !== localeVersion.name &&
      (manifest.kind === 'fragment' || manifest.kind === 'data')
    ) {
      const entries = manifest.kind === 'fragment' ? this.fragments : this.data;
      const refused = checkEntryName(
        manifest.kind,
        manifest.collection,
        data.name,
        (name) =>
          manifest.kind === 'fragment' ? this.fragments.isFragmentNameValid(name) : this.data.isDataNameValid(name),
        (name) => entries.getNameConflict(manifest.collection, name, id),
      );
      if (refused) {
        return { success: false, reason: refused.reason, error: new Error(refused.error) };
      }
    }

    // The target file path differs when the pathname or name changes
    let targetFilePath = filePath;
    if (pathname && localeVersion.pathname && pathname !== localeVersion.pathname && manifest.site) {
      targetFilePath = this.fileReader.getFilePath(manifest, {
        locale,
        mdxPageSource: localeVersion.mdxPageSource,
        pathname,
      });
    } else if (
      data.name &&
      localeVersion.name &&
      data.name !== localeVersion.name &&
      (manifest.kind === 'fragment' || manifest.kind === 'data')
    ) {
      // A fragment's or data entry's name is part of its file path, so a rename moves the file
      targetFilePath = this.fileReader.getFilePath(manifest, { locale, name: data.name });
    }

    try {
      // From the read to the etag of the written file, so the CLI and the dev server cannot interleave writes.
      return await withFileLocks(
        [filePath, targetFilePath],
        (lock) => this.updateUnderLock({ input, manifest, localeVersion, filePath, targetFilePath, pathname, lock }),
        this.lockOptions(),
      );
    } catch (error) {
      return { success: false, reason: 'write_error', error: writeFailure(targetFilePath, ensureError(error)) };
    }
  }

  private async updateUnderLock(args: {
    input: UpdateLocaleInput;
    manifest: ContentManifest;
    localeVersion: LocaleVersion;
    filePath: string;
    targetFilePath: string;
    pathname: string | undefined;
    lock: HeldLock;
  }): Promise<UpdateResult> {
    const { input, manifest, localeVersion, filePath, targetFilePath, pathname, lock } = args;
    const { id, locale, data, etag } = input;

    await this.recoverUnderLock(filePath, id, locale);
    if (targetFilePath !== filePath) await this.recoverUnderLock(targetFilePath, id, locale);

    // Read current content FIRST to get fresh etag
    const current = await this.fileReader.readLocaleFile(filePath, locale, { lock });
    if (!current) {
      return {
        success: false,
        reason: 'not_found',
      };
    }

    // A file without an id may have no dates either; it was served with those of the index.
    current.modified ||= localeVersion.modified;

    if (filePath.endsWith('.json') && !isUtf8(current.bytes)) {
      const error = new Error(`${filePath} is not UTF-8 text, so saving it would lose characters.`);
      return { success: false, reason: 'write_error', error };
    }

    // Use fresh etag from file, not stale manifest etag
    const currentEtag = current.etag;

    // A write built on this process's own last write that was since lost is refused, never merged against it:
    // the merge would read the lost edits as unchanged and keep the version that replaced them.
    const lost = await this.lostOwnWrite(id, locale, filePath, etag, current.text);
    if (lost) {
      return { success: false, reason: 'stale_write', currentEtag, lostWrite: lost };
    }

    const request = { manifest, localeVersion, locale, targetFilePath, data, pathname };
    const merged = etag === currentEtag ? {} : { merged: true as const };
    const prepared = etagCovers(manifest.kind, data, etag, currentEtag)
      ? this.prepareWrite({ ...request, current })
      : this.mergeStaleWrite({ ...request, current, filePath, etag });
    if (!('text' in prepared)) return prepared;
    const { text: writtenText, modified, newMeta, newContent, writerEtag } = prepared;
    // A save that leaves the file as it was is no edit: nothing is written, so modified keeps its date.
    const unstamped = { ...request, current, fileText: current.text, modified: current.modified };
    if (
      targetFilePath === filePath &&
      !data.modified &&
      this.serializeUpdatedFile({ ...unstamped, newMeta, newContent }) ===
        this.serializeUpdatedFile({ ...unstamped, data: {}, newMeta: current.meta, newContent: current.content })
    ) {
      return { success: true, etag: writerEtag ?? currentEtag, modified: new Date(current.modified), ...merged };
    }

    if (
      localeVersion.mdxPageSource === 'native' &&
      manifest.site &&
      (data.content !== undefined || 'publishAt' in data || 'unpublishAt' in data)
    ) {
      // Check the serialized result, including concurrent edits incorporated by the merge.
      const candidate = matter(writtenText, FRONT_MATTER);
      const invalid = await this.documentRefusal(manifest.site, candidate.content, candidate.data.unpublishAt);
      if (invalid) return invalid;
    }

    // Handle pathname changes - track history only for published content
    const pathnameHistory = buildPathnameHistory(
      localeVersion.pathname,
      pathname,
      isContentPublished({
        publishAt: resolvePublishDate(data.publishAt, current.publishAt),
        unpublishAt: resolvePublishDate(data.unpublishAt, current.unpublishAt),
      }),
      new Date().toISOString(),
    );

    // A name changed only in letter case is the same file on a case-insensitive disk.
    const moving = targetFilePath !== filePath && !(await isSameFile(filePath, targetFilePath));
    if (
      moving &&
      (await access(targetFilePath).then(
        () => true,
        () => false,
      ))
    ) {
      return { success: false, reason: 'write_error', error: new Error(`${targetFilePath} already exists`) };
    }

    try {
      if (targetFilePath !== filePath) await mkdir(dirname(targetFilePath), { recursive: true });

      const written = await guardedWrite({
        lock,
        target: targetFilePath,
        text: writtenText,
        startBytes: moving ? null : current.bytes,
        hooks: this.writeHooks,
        onClobber: (bytes) => this.recordClobber(id, locale, targetFilePath, bytes, current.text),
      });
      if (written.kind === 'changed') {
        // Another writer changed the file since the read: it refetches and merges, as for any stale write.
        return written.bytes
          ? { success: false, reason: 'stale_write', currentEtag: this.etagOf(targetFilePath, written.bytes) }
          : { success: false, reason: 'not_found' };
      }

      // The etag a read of the written file serves
      const newEtag = this.etagOf(targetFilePath, new TextEncoder().encode(writtenText));
      // The writer that took our lock over may share this log; its own write stays marked, so it still learns of a loss.
      if (written.takenOver) this.log.remember(targetFilePath, newEtag, writtenText);
      else this.markOwnWrite(targetFilePath, current, writtenText, newEtag, { writerEtag });

      // Build updated locale manifest with current publish data
      const updatedLocaleVersion: LocaleVersion = {
        ...localeVersion,
        sourcePath: targetFilePath,
        etag: newEtag,
        modified,
        meta: newMeta,
        ...(pathname && { pathname }),
        ...(data.name && { name: data.name }),
      };

      // Handle publish dates using shared function
      // First preserve current values if not updating
      if (current.publishAt && !('publishAt' in data)) {
        updatedLocaleVersion.publishAt = current.publishAt;
      }
      if (current.unpublishAt && !('unpublishAt' in data)) {
        updatedLocaleVersion.unpublishAt = current.unpublishAt;
      }

      // Then apply updates
      updatePublishDates(updatedLocaleVersion, data);

      // Update pathname history if changed
      if (Object.keys(pathnameHistory).length > 0) {
        updatedLocaleVersion.previousPathnames = {
          ...localeVersion.previousPathnames,
          ...pathnameHistory,
        };
      } else {
        // Preserve existing previousPathnames if no change, but only if it has content
        const existingPreviousPathnames = localeVersion.previousPathnames;
        if (existingPreviousPathnames && Object.keys(existingPreviousPathnames).length > 0) {
          updatedLocaleVersion.previousPathnames = existingPreviousPathnames;
        } else {
          // Remove empty previousPathnames object
          delete updatedLocaleVersion.previousPathnames;
        }
      }

      // Store the old locale manifest for rollback if needed
      const oldLocaleVersion = localeVersion;

      try {
        // Replace the locale so its old path/name mappings are removed first.
        this.contentIndex.removeLocale(id, locale);
        this.contentIndex.addContent(manifest, updatedLocaleVersion, newContent);

        // If pathname changed, delete the old file
        if (targetFilePath !== filePath) {
          try {
            // A name changed only in letter case is the same file on a case-insensitive disk: the
            // write went into it, so deleting the old path would delete the entry. Renaming it
            // gives the file its new name's case.
            if (await isSameFile(filePath, targetFilePath)) {
              await rename(filePath, targetFilePath);
              // The watcher reports the old spelling too; it holds our write, under the name the log does not know.
              this.markOwnWrite(filePath, current, writtenText, newEtag);
            } else {
              // Our own delete, so the watcher and the reload gate do not take the move for a foreign change.
              this.log.markOwnDelete(filePath);
              await guardedRemove({
                lock,
                target: filePath,
                startBytes: current.bytes,
                restore: false,
                hooks: this.writeHooks,
                onClobber: (bytes) => this.recordClobber(id, locale, filePath, bytes, current.text),
              });
            }
          } catch (error) {
            // Log but don't fail if old file deletion fails
            console.warn(`Failed to delete old file ${filePath}:`, error);
          }
        }
      } catch (error) {
        // Rollback on error to maintain the original locale and name mapping.
        this.contentIndex.removeLocale(id, locale);
        this.contentIndex.addContent(manifest, oldLocaleVersion, current.content);

        // If we wrote to a new file, try to clean it up. A name changed only in letter case wrote
        // into the entry's own file on a case-insensitive disk, and that file is kept.
        if (targetFilePath !== filePath && !(await isSameFile(filePath, targetFilePath))) {
          try {
            await unlink(targetFilePath);
          } catch {
            // Ignore cleanup errors
          }
        }

        throw error;
      }

      if (written.takenOver && !(await this.survivedTakeover(targetFilePath, current, writtenText, newEtag))) {
        throw new FileLockLostError(targetFilePath);
      }

      return {
        success: true,
        etag: writerEtag ?? newEtag,
        modified: new Date(modified),
        ...merged,
      };
    } catch (error) {
      return {
        success: false,
        reason: 'write_error',
        error: writeFailure(targetFilePath, ensureError(error)),
      };
    }
  }

  /** The file a write of `data` over `current` produces, with what it sets; write_error for invalid metadata. */
  private prepareWrite(args: UpdateRequest & { current: LocaleRead }): PreparedWrite | UpdateResult {
    const { current, data } = args;

    // Update modified timestamp for any change (metadata or content)
    let modified: string;
    if (shouldUpdateModifiedTimestamp(data)) {
      // Use provided modified timestamp or current time
      modified = data.modified || new Date().toISOString();
    } else if (data.modified) {
      // If modified timestamp is explicitly provided, always use it
      modified = data.modified;
    } else {
      // No changes and no explicit timestamp, keep current
      modified = current.modified || args.localeVersion.modified;
    }

    const {
      sortedMeta: newMeta,
      valid: metaValid,
      error: metaError,
    } = validateAndPrepareMetadata(applyMetaPatch(current.meta, data.meta ?? {}));

    // Validate new metadata
    if (!newMeta || !metaValid) {
      return {
        success: false,
        reason: 'write_error',
        error: new Error(metaError),
      };
    }

    // Merge updates
    const newContent = data.content ? { ...current.content, ...data.content } : current.content;
    const text = this.serializeUpdatedFile({ ...args, fileText: current.text, modified, newMeta, newContent });
    return { text, modified, newMeta, newContent };
  }

  /** The text of `current` (read as `fileText`) after a write of `data`. */
  private serializeUpdatedFile(
    args: UpdateRequest & {
      current: LocaleFileData;
      fileText: string;
      modified: string;
      newMeta: ContentMeta;
      newContent: ContentData;
    },
  ): string {
    const {
      manifest,
      localeVersion,
      current,
      fileText,
      targetFilePath,
      data,
      modified,
      newMeta,
      newContent,
      pathname,
    } = args;
    if (targetFilePath.endsWith('.mdx')) {
      // Build frontmatter with special fields and metadata
      const publishAt = resolvePublishDate(data.publishAt, current.publishAt);
      const unpublishAt = resolvePublishDate(data.unpublishAt, current.unpublishAt);
      const history =
        localeVersion.mdxPageSource === 'native'
          ? {
              ...current.previousPathnames,
              ...buildPathnameHistory(
                localeVersion.pathname,
                pathname,
                isContentPublished({ publishAt, unpublishAt }),
                modified,
              ),
            }
          : undefined;
      const frontmatterData = {
        id: manifest.id,
        // Missing in a file that has no id yet: the date it was served with
        created: current.created || localeVersion.created,
        modified,
        ...(publishAt && { publishAt }),
        ...(unpublishAt && { unpublishAt }),
        ...newMeta, // Spread metadata fields directly
        ...(history && Object.keys(history).length > 0 && { previousPathnames: history }),
      };

      // Extract just the content part from MDX (remove frontmatter if present)
      let mdxContentPart = newContent.mdx || '';
      if (localeVersion.mdxPageSource !== 'native' && mdxContentPart.startsWith('---')) {
        // Remove frontmatter if it exists
        const { content: contentOnly } = matter(mdxContentPart, FRONT_MATTER);
        mdxContentPart = contentOnly;
      }
      // The editor sends the body with LF breaks and without its last line end; give back the file's own, or none if it
      // had none.
      const fileEnd = /\r?\n$/.exec(fileText)?.[0];
      if (fileEnd && mdxContentPart !== '' && !mdxContentPart.endsWith('\n')) mdxContentPart += fileEnd;
      mdxContentPart = withBodyEnds(fileText, mdxContentPart);

      // Defensive guard: warn when a frontmatter-shaped block appears
      // mid-body. The load path strips frontmatter before it reaches the
      // editor, so this should never occur — if it does, surface it for
      // investigation instead of silently writing a file with stacked
      // frontmatter blocks.
      if (/\n---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/.test(mdxContentPart)) {
        console.warn(
          `[content-api] Embedded frontmatter-shaped block detected in body for ${targetFilePath}. ` +
            'This indicates a load-path regression or client-side leak.',
        );
      }

      // Lay the new front matter on the file's own so unchanged lines, line ends and the body gap stay byte-identical.
      const yaml = frontMatterText(serializeMdxWithFrontmatter(frontmatterData, ''));
      const body = mdxContentPart.replace(/^(?:\r?\n)+/, '');
      const block = frontMatterBlock(fileText, yaml);
      const eol = block.endsWith('\r\n') ? '\r\n' : '\n';
      const gap = frontMatterText(fileText) === '' ? eol : bodyGap(fileText);
      return `${block}${gap}${body}`;
    }

    if (targetFilePath.endsWith('.json')) {
      // Data files use "data" field instead of "content"
      const fileContent = JSON.parse(fileText);

      // Build updated data file structure; a publish date the update names replaces the file's, an empty one clears it
      // (JSON.stringify drops the undefined key).
      const updatedFile = {
        ...fileContent, // Keys the author added
        // Missing until the first save
        id: fileContent.id || manifest.id,
        type: 'json' as const,
        created: fileContent.created || localeVersion.created,
        modified,
        publishAt: ('publishAt' in data ? data.publishAt : fileContent.publishAt) || undefined,
        unpublishAt: ('unpublishAt' in data ? data.unpublishAt : fileContent.unpublishAt) || undefined,
        meta: newMeta,
        data: sortKeys(newContent.data || {}, { deep: true }),
      };

      // Serialize data file
      return JSON.stringify(sortKeys(updatedFile, { deep: true }), null, '\t');
    }

    // VXJSON for pages (puck)
    const fileContent = JSON.parse(fileText);

    // Build updated VXJSONFile structure
    const updatedFile: VXJSONFile = {
      id: fileContent.id || manifest.id,
      type: fileContent.type,
      created: fileContent.created || localeVersion.created,
      modified,
      publishAt: fileContent.publishAt,
      unpublishAt: fileContent.unpublishAt,
      previousPathnames: fileContent.previousPathnames,
      meta: newMeta,
      content: sortKeys(newContent, { deep: true }),
    };

    // Handle pathname changes and track history
    if (pathname && localeVersion.pathname && pathname !== localeVersion.pathname) {
      // Only add to history if content is published
      if (isContentPublished(current)) {
        if (!updatedFile.previousPathnames) {
          updatedFile.previousPathnames = {};
        }
        updatedFile.previousPathnames[localeVersion.pathname] = modified;
      }
    }

    // Handle publish date updates
    if ('publishAt' in data) {
      if (data.publishAt) {
        updatedFile.publishAt = data.publishAt;
      } else {
        delete updatedFile.publishAt;
      }
    }

    if ('unpublishAt' in data) {
      if (data.unpublishAt) {
        updatedFile.unpublishAt = data.unpublishAt;
      } else {
        delete updatedFile.unpublishAt;
      }
    }

    // Serialize using VXJSON format to ensure content is last
    return VXJSON.serialize(updatedFile);
  }

  /**
   * A write against a stale etag, merged field by field with what is on disk now: its base is the version this
   * process served for that etag. Only a same-field clash is refused, naming each clash; a rename, or a base this
   * process never served, stays a plain stale_write.
   */
  private mergeStaleWrite(
    args: UpdateRequest & { current: LocaleRead; filePath: string; etag: string },
  ): PreparedWrite | UpdateResult {
    const { manifest, localeVersion, locale, current, filePath, targetFilePath, data, etag } = args;
    const stale: UpdateResult = { success: false, reason: 'stale_write', currentEtag: current.etag };
    const renames =
      (data.pathname !== undefined && data.pathname !== localeVersion.pathname) ||
      (data.name !== undefined && data.name !== localeVersion.name);
    const baseText = this.log.get(filePath, etag);
    if (renames || baseText === undefined) return stale;

    const kind = mergeKindOf(filePath);
    try {
      const base = this.fileReader.localeDataOf(filePath, locale, new TextEncoder().encode(baseText), baseText);
      if (!base) throw new TypeError(`the version logged for ${etag} is not a canonical file`);
      const ours = this.prepareWrite({ ...args, current: base });
      if (!('text' in ours)) return ours;
      const result = mergeContent({
        kind,
        base: mergeInputOf(kind, baseText),
        ours: mergeInputOf(kind, ours.text),
        theirs: mergeInputOf(kind, current.text),
      });
      if (result.kind === 'conflict') {
        const sent = parseDualEtag(etag);
        const now = parseDualEtag(current.etag);
        const whole = manifest.kind === 'data';
        return {
          ...stale,
          conflictDetails: {
            metaChanged: whole || sent?.meta !== now?.meta,
            contentChanged: whole || sent?.content !== now?.content,
            conflicts: result.conflicts,
          },
        };
      }

      const text = mergedFileText(targetFilePath, result.value);
      const merged = this.fileReader.localeDataOf(targetFilePath, locale, new TextEncoder().encode(text), text);
      const checked = merged ? validateAndPrepareMetadata(merged.meta) : null;
      if (!merged || !checked?.valid || !checked.sortedMeta) {
        return {
          success: false,
          reason: 'write_error',
          error: new Error(checked?.error ?? 'the merged file is unreadable'),
        };
      }
      // The answer names the writer's own version: its next write then merges against what it holds, never against
      // changes it was not shown, which would read as removed by it.
      const writerEtag = this.etagOf(filePath, new TextEncoder().encode(ours.text));
      this.log.remember(filePath, writerEtag, ours.text);
      return {
        text,
        modified: merged.modified,
        newMeta: checked.sortedMeta,
        newContent: merged.content,
        writerEtag,
      };
    } catch (error) {
      // A malformed side (TypeError from the merge engine) writes nothing.
      return { success: false, reason: 'write_error', error: ensureError(error) };
    }
  }

  async deleteContent(id: string, etag: string): Promise<DeleteResult> {
    return this.withMutationLock(() => this.deleteContentSerialized(id, etag));
  }

  private async deleteContentSerialized(id: string, etag: string): Promise<DeleteResult> {
    const manifest = this.contentIndex.getManifest(id);
    const paths = manifest ? Array.from(localesOf(manifest), (lv) => this.fileReader.getFilePath(manifest, lv)) : [];
    try {
      return await withFileLocks(paths, (lock) => this.deleteContentLocked(id, etag, lock, paths), this.lockOptions());
    } catch (error) {
      return { success: false, error: ensureError(error) };
    }
  }

  /**
   * A locale file as a read under `lock` serves it; `etag` is null for a file no read can parse, and `bytes` too for
   * one that cannot be read at all (a directory in its place). Null when absent.
   */
  private async lockedFileState(
    filePath: string,
    locale: string,
    lock: HeldLock,
  ): Promise<{ etag: string | null; bytes: Uint8Array | null; text: string } | null> {
    const read = await this.fileReader.readLocaleFile(filePath, locale, { lock });
    if (read) return { etag: read.etag, bytes: read.bytes, text: read.text };
    const bytes = await readOrNull(filePath).catch(() => undefined);
    if (bytes === undefined) return { etag: null, bytes: null, text: '' };
    return bytes && { etag: null, bytes, text: textDecoder.decode(bytes) };
  }

  /** Removes a locked locale file only if it still holds `state`'s bytes; false when a change was put back. */
  private async removeLocaleFile(
    lock: HeldLock,
    id: string,
    locale: string,
    filePath: string,
    state: { bytes: Uint8Array | null; text: string } | null,
  ): Promise<boolean> {
    this.log.markOwnDelete(filePath);
    if (!state) return true; // already absent (git checkout, a manual rm): the desired end state
    if (!state.bytes) {
      // Nothing readable to compare: removed as before, and a failure (a directory there) fails this locale.
      await rm(filePath, { force: true });
      return true;
    }
    const { bytes: startBytes } = state;
    const removed = await guardedRemove({
      lock,
      target: filePath,
      startBytes,
      restore: true,
      hooks: this.writeHooks,
      onClobber: (bytes) => this.recordClobber(id, locale, filePath, bytes, state.text),
    });
    return removed.kind === 'removed';
  }

  /** The locale files of `manifest` a whole-content delete locks, reads and removes. */
  private lockedLocaleFiles(manifest: ContentManifest): LockedLocaleFile[] {
    return Array.from(localesOf(manifest), (version) => ({
      locale: version.locale,
      etag: version.etag,
      path: this.fileReader.getFilePath(manifest, version),
    }));
  }

  private async deleteContentLocked(
    id: string,
    etag: string,
    lock: HeldLock,
    lockedPaths: readonly string[],
  ): Promise<DeleteResult> {
    // Get manifest for this ID
    const manifest = this.contentIndex.getManifest(id);
    if (!manifest) {
      return {
        success: false,
        reason: 'not_found',
        error: new Error('Content not found'),
      };
    }

    // Capture paths and index validators before any read can yield to a watcher.
    const files = this.lockedLocaleFiles(manifest);
    const pathsRefusal = lockedPathsRefusal(etag, files, lockedPaths);
    if (pathsRefusal) return pathsRefusal;

    const states = await Promise.all(files.map((file) => this.lockedFileState(file.path, file.locale, lock)));
    const etagRefusal = lockedEtagRefusal(etag, files, states);
    if (etagRefusal) return etagRefusal;

    // Reads may yield to a reindex: check the captured membership, paths and index versions again.
    const afterManifest = this.contentIndex.getManifest(id);
    const reindexed = reindexedRefusal(etag, files, afterManifest && this.lockedLocaleFiles(afterManifest));
    if (reindexed) return reindexed;

    // Settled, not all: Promise.all let one rejection abandon the others
    // AFTER they had already unlinked, so the caller was told the delete
    // failed while the content was gone and the index still listed it. A file
    // already absent (git checkout, a manual rm) is the common cause, and for
    // a delete that is the desired end state, not an error.
    const outcomes = await Promise.allSettled(
      files.map(async (file, i) => {
        if (!(await this.removeLocaleFile(lock, id, file.locale, file.path, states[i]))) {
          throw new Error(`${file.path} changed while it was being deleted; it was kept`);
        }
      }),
    );

    // Reflect exactly the files removed, whether all succeeded or only some. Failed locales and new outside imports
    // stay indexed rather than becoming unreachable orphans.
    for (const [position, outcome] of outcomes.entries()) {
      if (outcome.status === 'fulfilled') {
        this.contentIndex.removeLocale(id, files[position].locale);
      }
    }

    const failure = outcomes.find((outcome) => outcome.status === 'rejected');
    return failure ? { success: false, error: ensureError(failure.reason) } : { success: true };
  }

  async deleteLocalized(input: DeleteLocaleInput): Promise<DeleteResult> {
    return this.withMutationLock(() => this.deleteLocalizedSerialized(input));
  }

  private async deleteLocalizedSerialized(input: DeleteLocaleInput): Promise<DeleteResult> {
    const manifest = this.contentIndex.getManifest(input.id);
    const localeVersion = manifest?.locales[input.locale];
    const paths = manifest && localeVersion ? [this.fileReader.getFilePath(manifest, localeVersion)] : [];
    try {
      return await withFileLocks(paths, (lock) => this.deleteLocalizedLocked(input, lock), this.lockOptions());
    } catch (error) {
      return { success: false, error: ensureError(error) };
    }
  }

  private async deleteLocalizedLocked(input: DeleteLocaleInput, lock: HeldLock): Promise<DeleteResult> {
    const { id, locale, etag } = input;

    // Get manifest for this ID
    const manifest = this.contentIndex.getManifest(id);
    if (!manifest) {
      return {
        success: false,
        reason: 'not_found',
        error: new Error('Content not found'),
      };
    }

    // Check if this locale exists
    const localeVersion = manifest.locales[locale];
    if (!localeVersion) {
      return {
        success: false,
        reason: 'not_found',
        error: new Error('Locale not found'),
      };
    }

    // Verify etag matches this locale
    if (localeVersion.etag !== etag) {
      return {
        success: false,
        reason: 'stale_write',
        currentEtag: localeVersion.etag,
        error: new Error('Invalid etag for locale'),
      };
    }

    // The file on disk, not the index, which only learns of another process's write when the watcher reindexes.
    const filePath = this.fileReader.getFilePath(manifest, localeVersion);
    const state = await this.lockedFileState(filePath, locale, lock);
    if (state && state.etag !== null && state.etag !== etag) {
      return {
        success: false,
        reason: 'stale_write',
        currentEtag: state.etag,
        error: new Error('The locale file changed on disk since it was read'),
      };
    }

    // Don't allow deleting the last locale. Count actual locales, not
    // manifest keys — removeLocale clears a locale by assigning undefined
    // and keeping the key, so after an earlier translation delete the key
    // count still includes the dead slot and the guard would wave the
    // genuinely last locale through.
    if (Array.from(localesOf(manifest)).length === 1) {
      return {
        success: false,
        error: new Error('Cannot delete the last locale. Use deleteContent to delete all content.'),
      };
    }

    try {
      // Delete the locale file. A file already absent (git checkout, a
      // manual rm) is the desired end state of a delete, not an error —
      // same stance deleteContent takes. Failing on it left the deleted
      // translation routable and cached while reporting failure.
      if (!(await this.removeLocaleFile(lock, id, locale, filePath, state))) {
        return {
          success: false,
          reason: 'stale_write',
          currentEtag: localeVersion.etag,
          error: new Error('The locale file changed while it was being deleted; it was kept'),
        };
      }

      // Remove locale from manifest and index. removeLocale clears the
      // manifest field itself, and returns early if it is already cleared —
      // clearing it here first skipped the pathname-index and content-cache
      // cleanup, leaving the deleted translation routable and cached.
      this.contentIndex.removeLocale(manifest.id, locale);

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: ensureError(error),
      };
    }
  }

  getSite(siteName: string): Site | null {
    if (siteName === 'fragments') {
      throw new Error('Use `fragments` property instead of getSite("fragments")');
    }

    // Own-key only: the name is caller-supplied, and an inherited key like
    // `constructor` would resolve to a truthy non-Site.
    return Object.hasOwn(this.sites, siteName) ? this.sites[siteName] : null;
  }

  *listAllContent(filters?: GlobalFilters): Generator<ContentManifest> {
    yield* filterContentWithIndexes(this.contentIndex, filters, this.sitesConfig);
  }
  *findUntranslatedContent(targetLocale: string, options?: FindOptions): Generator<ContentManifest> {
    yield* this.contentIndex.findUntranslatedContent(targetLocale, options);
  }

  /**
   * Reindex files that were added or changed after initial creation
   *
   * This method:
   * 1. Either scans for all content files or processes specific paths
   * 2. Uses the path index to check if files are already indexed
   * 3. Indexes new files or force-reindexes specified files
   * 4. Optionally handles file deletions
   *
   * @param paths - Optional array of specific file paths to reindex. If not provided, scans all content files.
   * @param options - Options for reindexing behavior
   * @returns Statistics about the reindexing operation
   */
  async reindex(paths?: string[], options?: { handleDeletions?: boolean }): Promise<ReindexResult> {
    const filesToProcess = paths?.map((path) => resolve(path)) ?? (await this.fileReader.scanContentFiles());
    // A file watcher reports a save the moment its file is in place, before the save has updated the index. Who refreshes
    // from the index after this would miss the entry, so let the save finish.
    if (paths) await Promise.all(filesToProcess.map((path) => this.runningSaveEnded(path)));
    await this.recoverLeftoverAsides(filesToProcess);
    let filesSkipped = 0;
    let filesProcessed = 0;
    let filesDeleted = 0;
    let errors = 0;
    const filesToIndex: string[] = [];
    const updated: LocalizedManifest[] = [];
    const deleted: Array<{ id: string; locale: string; kind: 'page' | 'fragment' | 'data' }> = [];

    // Check each file
    for (const filePath of filesToProcess) {
      // Check if file exists (for deletion handling)
      if (options?.handleDeletions && paths) {
        try {
          await readFile(filePath);
        } catch {
          // File doesn't exist - remove from index
          const parsed = this.parseFilePath(filePath);
          if (parsed) {
            const manifest = this.entryAt(filePath);
            if (manifest) {
              // Track the deletion
              deleted.push({
                id: manifest.id,
                locale: parsed.locale,
                kind: parsed.kind,
              });

              // Remove the specific locale or entire entry if it's the last locale
              if (Object.keys(manifest.locales).length === 1) {
                this.contentIndex.removeEntry(manifest.id);
              } else {
                // Remove just this locale. removeLocale clears the manifest field itself and returns early
                // if it is already cleared, so clearing it here first left the locale's name taken.
                this.contentIndex.removeLocale(manifest.id, parsed.locale);
              }
              filesDeleted++;
            }
          }
          continue;
        }
      }

      const parsed = this.parseFilePath(filePath);
      if (!parsed) {
        console.warn(`Skipping unrecognized file pattern: ${filePath}`);
        errors++;
        continue;
      }

      // Check if this path is already indexed
      let isIndexed = false;
      if (parsed.kind === 'fragment' && parsed.name) {
        // Check fragment index by name
        const manifest = this.contentIndex.getFragmentByName(parsed.collection, parsed.name, parsed.locale);
        isIndexed = !!manifest;
      } else if (parsed.kind === 'page' && parsed.site && parsed.pathname) {
        // Check site index by pathname
        const manifest = this.contentIndex.getByPathname(parsed.site, parsed.pathname, parsed.locale);
        isIndexed = !!manifest;
      } else if (parsed.kind === 'data' && parsed.name) {
        // Check data index by name
        const manifest = this.contentIndex.getDataByName(parsed.collection, parsed.name, parsed.locale);
        isIndexed = !!manifest;
      }

      if (isIndexed) {
        if (!paths) {
          // A full scan skips an indexed file, but a data file replaced since may hold another id by now. All old
          // entries go before the first file is indexed, so files that swap their ids each find the new one free.
          // oxlint-disable-next-line no-await-in-loop -- reading a large folder at once can run out of file handles.
          const file = parsed.kind === 'data' ? await this.fileIdOf(filePath) : null;
          const held = file && this.entryAt(filePath);
          if (held && held.id !== file.id) {
            this.contentIndex.removeLocale(held.id, parsed.locale);
            filesToIndex.push(filePath);
          } else {
            filesSkipped++;
          }
        } else {
          // For specific paths, check if the file has changed
          const fileStats = await readFile(filePath);
          let currentManifest: ContentManifest | null = null;
          if (parsed.kind === 'fragment' && parsed.name) {
            currentManifest = this.contentIndex.getFragmentByName(parsed.collection, parsed.name, parsed.locale);
          } else if (parsed.kind === 'data' && parsed.name) {
            currentManifest = this.contentIndex.getDataByName(parsed.collection, parsed.name, parsed.locale);
          } else if (parsed.kind === 'page' && parsed.site && parsed.pathname) {
            currentManifest = this.contentIndex.getByPathname(parsed.site, parsed.pathname, parsed.locale);
          }

          if (currentManifest) {
            // Calculate current file etag
            const buffer = fileStats as Uint8Array;
            let currentEtag: string;

            if (filePath.endsWith('.mdx')) {
              const contentPos = findMdxContentStartPosition(buffer);
              const etags = calculateEtagsFromMdxBuffer(buffer, contentPos);
              currentEtag = `${etags.metaEtag}.${etags.contentEtag}`;
            } else if (filePath.endsWith('.vxjson')) {
              const etagResult = VXJSON.calculateETags(buffer);
              if (!etagResult.success) {
                // File needs repair - add to filesToIndex for repair
                filesToIndex.push(filePath);
                continue;
              }
              currentEtag = etagResult.contentEtag
                ? `${etagResult.metaEtag}.${etagResult.contentEtag}`
                : etagResult.metaEtag;
            } else if (filePath.endsWith('.json')) {
              // For JSON data files, use content hash as etag
              currentEtag = xxh64(buffer).toString(16);
            } else {
              // Unknown file type, skip
              filesSkipped++;
              continue;
            }

            // Only reindex if etag changed
            const existingEtag = currentManifest.locales[parsed.locale]?.etag;

            if (existingEtag === currentEtag) {
              const relativePath = filePath.replace(`${this.absoluteContentRoot}/`, '');
              console.log(`[Content] skip ${relativePath} (unchanged)`);
              filesSkipped++;
            } else {
              filesToIndex.push(filePath);
            }
          } else {
            // Not indexed yet
            filesToIndex.push(filePath);
          }
        }
      } else {
        // Not indexed yet
        filesToIndex.push(filePath);
      }
    }

    // One changed file can free an id or take it from the file whose path gives it, so the files refused for an id
    // are examined again: the index then holds what a start over the same files would.
    const refused = paths
      ? this.contentIndex.getProblems().flatMap(({ path, reason }) => (reason === 'duplicate-id' ? [path] : []))
      : [];
    for (const path of refused) if (!filesToIndex.includes(path) && existsSync(path)) filesToIndex.push(path);

    // Index the files
    const buffers = Array.from({ length: Math.min(filesToIndex.length, 100) }, () => new Uint8Array(4096));

    // Drop the previous verdicts for every file this pass re-examines, so
    // problems do not pile up across reindexes. A full scan re-examines every
    // file that is not already indexed — and a file with a problem is never
    // indexed — so it can start from an empty slate.
    if (paths) {
      this.contentIndex.dropProblems(new Set([...filesToIndex, ...refused]));
    } else {
      this.contentIndex.clearProblems();
    }

    const deferred = new Set<string>();
    for (let i = 0; i < filesToIndex.length; i++) {
      const filePath = filesToIndex[i];
      const bufferIndex = i % buffers.length;

      try {
        // oxlint-disable-next-line no-await-in-loop -- each file reuses a buffer slot and observes index claims from the previous file.
        const result = await this.fileReader.parseFileHeaderWithRepair(filePath, buffers[bufferIndex]);
        if (result) {
          const { manifest, localeVersion, content, idFromPath } = result;
          const { locale } = localeVersion;

          // The file has another id than before: its old entry goes with the old id.
          const previous = this.entryAt(filePath);
          if (previous && previous.id !== manifest.id) this.contentIndex.removeLocale(previous.id, locale);

          if (idFromPath) {
            // After every other file, as one of them may declare the same id or, unreadable, still name it.
            if (!deferred.has(filePath)) {
              deferred.add(filePath);
              filesToIndex.push(filePath);
              continue;
            }
            // oxlint-disable-next-line no-await-in-loop -- reads the problems the files before this one left.
            const holder = (await this.fileReader.unreadableClaims()).get(`${manifest.id}::${locale}`);
            if (holder !== undefined) {
              this.recordIndexProblem(filePath, 'duplicate-id', duplicateIdMessage(manifest.id, locale, holder));
              filesSkipped++;
              continue;
            }
          } else {
            const holderPath = this.contentIndex.getLocaleVersion(manifest.id, locale)?.sourcePath;
            // oxlint-disable-next-line no-await-in-loop -- each file observes index claims from the previous file.
            if (holderPath && holderPath !== filePath && (await this.fileIdOf(holderPath))?.idFromPath) {
              // This file declares the id the other one only gets from its path, so it takes it.
              this.contentIndex.removeLocale(manifest.id, locale);
              this.recordIndexProblem(holderPath, 'duplicate-id', duplicateIdMessage(manifest.id, locale, filePath));
            }
          }

          // A different file already claims this id+locale. Its file still
          // being on disk is what tells a stray copy (refuse, or it merges
          // over the original and a page silently stops existing) apart from
          // an out-of-band rename (the old path is gone — this file is the
          // entry's new home and must keep merging).
          const claimant = this.contentIndex.getManifest(manifest.id);
          const claimedLocale = claimant?.locales[localeVersion.locale];
          const claimantPath = claimant && claimedLocale && this.fileReader.getFilePath(claimant, claimedLocale);
          if (claimantPath && claimantPath !== filePath) {
            // Checked without awaiting: another reindex must not take the claim between this check and the add below.
            if (existsSync(claimantPath)) {
              this.recordIndexProblem(
                filePath,
                'duplicate-id',
                duplicateIdMessage(manifest.id, localeVersion.locale, claimantPath),
              );
              filesSkipped++;
              continue;
            }
            // The old name goes with the old file. A site index moves a page itself, keeping its old address as a redirect.
            if (claimant.kind !== 'page') this.contentIndex.removeLocale(claimant.id, localeVersion.locale);
          }

          // Add to index
          this.contentIndex.addContent(manifest, localeVersion, content);
          filesProcessed++;

          // Create LocalizedManifest for the updated list
          const localizedManifest: LocalizedManifest = {
            id: manifest.id,
            type: manifest.type,
            kind: manifest.kind,
            site: manifest.site,
            collection: manifest.collection,
            localized: localeVersion,
          };
          updated.push(localizedManifest);
        }
      } catch (error) {
        console.error(`Failed to reindex ${filePath}: ${messageOf(error)}`);
        this.recordIndexProblem(filePath, 'index-error', messageOf(error));
        errors++;
      }
    }

    const result: ReindexResult = {
      filesProcessed,
      filesSkipped,
      updated,
    };

    if (options?.handleDeletions && deleted.length > 0) {
      result.filesDeleted = filesDeleted;
      result.deleted = deleted;
    }

    if (errors > 0) {
      result.errors = errors;
    }

    return result;
  }

  /**
   * Read content directly from cache
   * For testing purposes - returns null if not cached
   */
  async readFromCache(id: string, locale: string): Promise<ContentData | null> {
    return this.contentIndex.getCachedContent(id, locale);
  }

  async getContentAsBuffer(
    id: string,
    locale: string,
  ): Promise<{
    buffer: Uint8Array;
    etag: string;
    contentType: 'application/json' | 'text/mdx';
  } | null> {
    const manifest = this.contentIndex.getManifest(id);
    if (!manifest?.locales[locale]) {
      return null;
    }

    const localeVersion = manifest.locales[locale];
    const filePath = this.fileReader.getFilePath(manifest, localeVersion);
    const buffer = (await readFile(filePath)) as Uint8Array;
    const contentType = filePath.endsWith('.mdx') ? 'text/mdx' : 'application/json';

    // Calculate ETag based on file type
    let etag: string;
    if (contentType === 'text/mdx') {
      const etags = calculateEtagsFromMdxBuffer(buffer, findMdxContentStartPosition(buffer));
      etag = `${etags.metaEtag}.${etags.contentEtag}`;
    } else {
      // Calculate ETags for JSON
      const etagResult = VXJSON.calculateETags(buffer);

      if (!etagResult.success) {
        throw new Error(`Invalid VXJSON format in getContentAsBuffer: ${etagResult.error}`);
      }

      etag = etagResult.contentEtag ? `${etagResult.metaEtag}.${etagResult.contentEtag}` : etagResult.metaEtag;
    }

    return { buffer, etag, contentType };
  }

  async batchUpdate(operations: UpdateLocaleInput[]): Promise<BatchResult> {
    // First, validate all operations can succeed
    const validationResults: Array<{
      op: UpdateLocaleInput;
      manifest: ContentManifest;
      localeVersion: LocaleVersion;
      current?: LocaleFileData;
    }> = [];

    for (const op of operations) {
      const manifest = this.contentIndex.getManifest(op.id);
      if (!manifest) {
        // Content not found
        return {
          operations: operations.map((o) => ({
            id: o.id,
            locale: o.locale,
            updated: false,
            error: new Error('Content not found'),
          })),
          success: false,
          updated: 0,
          failed: operations.length,
        };
      }

      const localeVersion = manifest.locales[op.locale];
      if (!localeVersion) {
        // Locale not found
        return {
          operations: operations.map((o) => ({
            id: o.id,
            locale: o.locale,
            updated: false,
            error: new Error('Locale not found'),
          })),
          success: false,
          updated: 0,
          failed: operations.length,
        };
      }

      // Check etag
      if (localeVersion.etag !== op.etag) {
        // Stale write detected
        return {
          operations: operations.map((o) => ({
            id: o.id,
            locale: o.locale,
            updated: false,
            error: new Error('Stale write'),
          })),
          success: false,
          updated: 0,
          failed: operations.length,
        };
      }

      // Read current content for validation
      const filePath = this.fileReader.getFilePath(manifest, localeVersion);
      // oxlint-disable-next-line no-await-in-loop -- stop at the first invalid operation before later reads can perform repair.
      const current = await this.fileReader.readLocaleFile(filePath, op.locale);
      if (!current) {
        return {
          operations: operations.map((o) => ({
            id: o.id,
            locale: o.locale,
            updated: false,
            error: new Error('Failed to read content'),
          })),
          success: false,
          updated: 0,
          failed: operations.length,
        };
      }

      // Validate metadata size if updating
      if (op.data.meta) {
        const newMeta = applyMetaPatch(current.meta, op.data.meta);
        const validation = validateAndPrepareMetadata(newMeta);
        if (!validation.valid) {
          return {
            operations: operations.map((o) => ({
              id: o.id,
              locale: o.locale,
              updated: false,
              error: new Error(validation.error!),
            })),
            success: false,
            updated: 0,
            failed: operations.length,
          };
        }
      }

      validationResults.push({ op, manifest, localeVersion, current });
    }

    // All validations passed, now perform updates
    const results: BatchOperationResult[] = [];
    let updated = 0;

    for (const { op } of validationResults) {
      const result = await this.updateLocalized(op);
      if (result.success) {
        updated++;
        results.push({ id: op.id, locale: op.locale, updated: true, etag: result.etag });
      } else {
        // This shouldn't happen if validation was correct
        results.push({ id: op.id, locale: op.locale, updated: false, error: result.error });
      }
    }

    return {
      operations: results,
      success: updated === operations.length,
      updated,
      failed: operations.length - updated,
    };
  }
}

/** Whether two paths name one file, as 'hero.en.mdx' and 'Hero.en.mdx' do on a case-insensitive disk. */
async function isSameFile(a: string, b: string): Promise<boolean> {
  const [statA, statB] = await Promise.all([stat(a), stat(b)]).catch(() => [null, null]);
  return statA !== null && statB !== null && statA.dev === statB.dev && statA.ino === statB.ino;
}
