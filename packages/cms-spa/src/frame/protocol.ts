/**
 * The contract between the editor page and the parent frame around it: the
 * messages on their shared port, the methods either side may call, and the
 * parent origins the page accepts. Both sides import it from here.
 */
import type { ContentAPIClient, DataCollectionEntry } from '@conloca/content-api-client';
import { type PageConversionFacts, readPageConversionFacts } from '../convert-pages.js';
import type { StaleEditorQueries } from '../editor-queries.js';
import type { DocOpenResult, LiveMessage, LiveStatus, PresencePeer } from '../live/messages.js';
import type { ThemePreference } from '../theme.js';
import type { SaveState } from '../types.js';
import type { EditorWriteRefusal, PreviewCapability } from '../ui-config.js';
import type { HELLO_TYPE } from './parent-hello.js';

export {
  EDITOR_HOST_PROTOCOL,
  EDITOR_HOST_PROTOCOLS,
  type EditorFrameFailure,
  type EditorHostPageData,
} from '@conloca/content-api-client';
export type { PageConversionFacts } from '../convert-pages.js';
export { isJsonValue } from '../live/messages.js';
export { CONTENT_METHOD_CLASSIFICATION } from '../write-access.js';

export interface ProtocolRange {
  min: number;
  max: number;
}

export { acceptsParentOrigin, HELLO_TYPE } from './parent-hello.js';

/** The parent's window message; it carries exactly one port. */
export interface Hello {
  type: typeof HELLO_TYPE;
  protocols: ProtocolRange;
}

/** The page's answer to a hello, with the identity its build baked in, so the parent can compare it. */
export interface Accepted {
  kind: 'accepted';
  protocol: number;
  repo: string | null;
  siteId: string;
  reinit?: true;
}

/** The page listens for one hello per document. Re-init carries one new port on the accepted channel, never a second hello. */
export interface Reinit {
  kind: 'reinit';
}

export interface Nack {
  kind: 'nack';
  code: 'origin-rejected' | 'unsupported-protocol';
  /** The protocol the page speaks, sent with `unsupported-protocol`. */
  page?: number;
}

/** The parent's settings, sent once after `accepted`. */
export interface Init {
  kind: 'init';
  initialPath: string;
  readOnly: EditorWriteRefusal | null;
  previewCapability: PreviewCapability;
  theme: ThemePreference;
  locales?: { list: string[]; defaultLocale: string };
  mediaEnabled: boolean;
  /** Facts the prompt for converting existing pages needs; absent while the parent does not know them. */
  pageConversion?: PageConversionFacts;
  /** The parent carries co-edited documents (`doc.*` methods and events); absent, the page keeps the single-editor path. */
  docChannel?: true;
  /** The parent serves the draft tools (`conflicts.*`, `pages.discard`, `snapshots.*`); absent, the page has none. */
  draftTools?: boolean;
  /** The parent shows the page editor's header actions in its own toolbar (`chrome.*` events); absent, the page keeps its header. */
  hostChrome?: true;
  /** What earlier pages in this frame held unsaved (`data.unsaved`) for this account, branch and site; absent for none. */
  unsavedData?: UnsavedData[];
}

/** What a data entry's form holds in one language that only its Save stores. */
export interface UnsavedDataEdit {
  values: DataCollectionEntry['data'];
  /** The fields the user changed, each with its value before the first change. */
  before: DataCollectionEntry['data'];
  /** The version it was typed over, which its Save checks; null while that is not known. */
  etag: string | null;
}

export interface UnsavedData {
  id: string;
  locale: string;
  /** Null once nothing is unsaved: it was saved, or the user left without it. */
  edit: UnsavedDataEdit | null;
}

export interface Ready {
  kind: 'ready';
}

export interface Call {
  kind: 'call';
  id: number;
  method: string;
  args: unknown[];
}

export type Result =
  | { kind: 'result'; id: number; ok: true; value: unknown }
  | { kind: 'result'; id: number; ok: false; error: WireError };

export interface FrameEvent {
  kind: 'event';
  name: string;
  payload: unknown;
}

export type ControlMessage = Accepted | Nack | Init | Ready | Reinit;
export type FrameMessage = ControlMessage | Call | Result | FrameEvent;

/** Codes of the errors the channel itself raises. */
export type RpcErrorCode = 'method_not_allowed' | 'bad_arguments' | 'rate_limited';

/** An error as it crosses the port; the receiving side rebuilds the matching class. */
export interface WireError {
  /** `APIClientError`, `StaleWriteError`, `ContentWriteRefusedError`, `RpcError` or `Error`. */
  name: string;
  message: string;
  /** `APIClientError.code`, or an {@link RpcErrorCode}. */
  code?: string;
  /** `APIClientError.details`. */
  details?: unknown;
  /** `StaleWriteError.data`. */
  data?: unknown;
  /** `ContentWriteRefusedError.method`. */
  method?: string;
  refusal?: { reason: string };
}

/** The argument of `media.load`. */
export interface MediaLoadInput {
  /** `'serve'` loads a draft address, `'repo'` an image file on the branch. */
  route: 'serve' | 'repo';
  /** Relative to the media root (`uploads/hero.png`): raw, never URL-encoded, no leading slash. */
  path: string;
  /** Asks for a copy at most this many pixels wide; the host may answer the original. */
  width?: number;
}

/** The answer to `preview.open`. */
export type PreviewOpenResult =
  | { ok: true; previewCapability?: Exclude<PreviewCapability, 'unavailable'> }
  | {
      ok: false;
      reason: 'not-deployed';
      message: string;
      /** Omitted or undefined is unknown; only unavailable establishes a definitive refusal. */
      previewCapability?: Exclude<PreviewCapability, 'available'>;
    }
  | {
      ok: false;
      reason: 'not-allowed';
      message: string;
      /** A session restriction cannot establish whether the site serves preview. */
      previewCapability?: 'unknown';
    }
  | { ok: false; reason: 'popup-blocked' };

/** The answer to `site.open`; a refused path rejects with `RpcError` `bad_arguments`. */
export type SiteOpenResult = { ok: true } | { ok: false; reason: 'popup-blocked' };

/** The open page editor's header as the parent's toolbar shows it (`hostChrome`). */
export interface ChromeState {
  /**
   * `null` while no page editor is open. `path` is the page's address or file (the name's tooltip), `back` names ←,
   * `settings` says whether the page has page settings (a fragment has none).
   */
  page: { title: string; path: string; back: string; settings: boolean } | null;
  /** `null` when the page has no Save: it is saved as it is edited. */
  save: { state: SaveState; dirty: boolean } | null;
  /**
   * `path`: Preview opens the page at this path on the site the shell is bound to, which the shell opens itself in the
   * click; percent-encoded so it passes `isFramePath` (`''` while the page has none, which a path that fails it also
   * reads as); `pressed`: Preview is a toggle (a side pane) in this state.
   */
  preview: { disabledReason?: string; pending: boolean; path?: string; pressed?: boolean } | null;
  locale: { current: string; available: string[] } | null;
  /** Preview choices for an open fragment. Only the editor knows the corresponding paths. */
  looks?: { current: string; available: string[] };
  peers: { name: string; image?: string }[];
  /** The page offers its draft actions: discard its changes, recent versions. */
  drafts: boolean;
  /** With `page: null`: the route settled with no page editor (it did not load). Absent while one may still report. */
  noPage?: true;
}

/** Each event name and its payload. */
export interface FrameEventPayloads {
  /** `windowText`: an open window holds typed text only it can store, so no flush saves it; absent for none. */
  'editor.dirty': { dirty: boolean; windowText?: true };
  /** A data entry's unsaved edit changed; the parent hands it to the page that replaces this one. */
  'data.unsaved': UnsavedData;
  /** Whether an editable inside the child document owns focus. */
  'editor.focus': { editable: boolean };
  'shortcut.save': null;
  'editor.stale': null;
  'load.failed': {
    stage: 'site' | 'css' | 'ui';
    /** For logs; the parent shows its own text. */
    message: string;
  };
  'route.changed': { path: string; replace: boolean };
  'route.navigate': { path: string };
  'readOnly.changed': { readOnly: EditorWriteRefusal | null };
  'previewCapability.changed': { previewCapability: PreviewCapability };
  'theme.changed': { theme: ThemePreference };
  /** The phone keyboard covers the parent's viewport while a field in the page is edited. */
  'viewport.keyboard': { open: boolean };
  'pageConversion.changed': { pageConversion: PageConversionFacts | null };
  'queries.stale': { queries: StaleEditorQueries };
  /** An update to an open doc, sent by either side. */
  'doc.update': { docKey: string; update: Uint8Array };
  /** The doc was replaced by a new generation; the page drops `docKey` and opens `next`. */
  'doc.replaced': { docKey: string; next: DocOpenResult };
  'presence.set': { docKey: string; selection: { blockId: string | null } };
  'presence.peers': { docKey: string; peers: PresencePeer[] };
  'live.message': LiveMessage;
  'live.status': LiveStatus;
  /** The page holds work the parent lacks for `docKey` (a refused or failed write, invalid values), shown with `message`. */
  'doc.held': { docKey: string; held: boolean; message: string | null };
  /** The page's header changed; sent only with `hostChrome`. */
  'chrome.state': ChromeState;
  /** The parent's toolbar asks the open page editor for what its header buttons did. */
  'chrome.preview': Record<string, never>;
  'chrome.locale': { locale: string };
  'chrome.look': { look: string };
  'chrome.pageSettings': Record<string, never>;
  'chrome.exit': Record<string, never>;
  'chrome.save': Record<string, never>;
  'chrome.drafts': { action: 'discard' | 'versions' };
}

/** Content methods the page may call; the parent refuses every other client method. */
export const FRAME_CONTENT_METHODS = [
  'getContent',
  'getContentManifest',
  'getPageSnapshot',
  'getLocalized',
  'getLocalizedWithManifest',
  'getSitePages',
  'getFragments',
  'getData',
  'getDataCollections',
  'listAllContent',
  'getSitesConfig',
  'getPageByPathname',
  'getFragmentByName',
  'getFragmentUsage',
  'getDataByName',
  'isPathnameAvailable',
  'isDataNameAvailable',
  'createContent',
  'updateLocalized',
  'addLocale',
  'deleteContent',
  'deleteLocalized',
  'batchUpdate',
  'movePage',
  'listAssets',
  'getAsset',
  'listFolder',
  'getFolderTree',
  'getAssetUsage',
  'uploadAsset',
  'importAssetUrl',
  'deleteAsset',
  'createFolder',
  'updateAssetMetadata',
  'moveAssets',
] as const satisfies readonly (keyof ContentAPIClient)[];

/** Parent-side methods the page may call; `site.open` takes `{ path }`, the page pathname relative to the site base. */
export const FRAME_HOST_METHODS = [
  'mediaBridge.getAssetScope',
  'mediaBridge.getMediaIssue',
  'media.load',
  'preview.open',
  'site.open',
  /** Takes a `DocOpenRequest`, answers a `DocOpenResult`. */
  'doc.open',
  /** Takes `{ docKey }`. */
  'doc.close',
  /** Answers an `EditorFlushResult` once every local update is acknowledged. */
  'doc.flush',
  /** Takes a `PageRef`, answers `PageConflict[]`. */
  'conflicts.list',
  /** Takes a `ResolveConflictInput`, answers a `ResolveConflictOutcome`. */
  'conflicts.resolve',
  /** Takes a `PageRef`, answers a `DiscardOutcome`; the parent confirms discarding other people's work itself. */
  'pages.discard',
  /** Takes a `PageRef`, answers `EarlierVersion[]`. */
  'snapshots.list',
  /** Takes `{ snapshotId }`, answers a `RestoreVersionOutcome`. */
  'snapshots.restore',
  /** Takes `{ snapshotId }`, answers the version's file as text; an older parent refuses it. */
  'snapshots.read',
  /** Takes nothing, answers `PageNote[]`; an older parent refuses it, and the page then shows no notes. */
  'listPageNotes',
  /**
   * Takes nothing, answers the note under the page settings' publish dates or null; an older parent refuses it, and
   * the page then shows none.
   */
  'pageSettings.publishDateNote',
] as const;

/**
 * The parent calls this on the page and gets an `EditorFlushResult`. Its `message` is for logs; the parent shows its
 * own text.
 */
export const EDITOR_FLUSH_METHOD = 'editor.flush';

export type FrameMethod = (typeof FRAME_CONTENT_METHODS)[number] | (typeof FRAME_HOST_METHODS)[number];

/** The most arguments each method takes, as the client declares them. */
export const FRAME_METHOD_MAX_ARGS = {
  getContent: 1,
  getContentManifest: 1,
  getPageSnapshot: 2,
  getLocalized: 2,
  getLocalizedWithManifest: 2,
  getSitePages: 2,
  getFragments: 2,
  getData: 2,
  getDataCollections: 0,
  listAllContent: 1,
  getSitesConfig: 0,
  getPageByPathname: 3,
  getFragmentByName: 3,
  getFragmentUsage: 1,
  getDataByName: 3,
  isPathnameAvailable: 4,
  isDataNameAvailable: 3,
  createContent: 1,
  updateLocalized: 1,
  addLocale: 1,
  deleteContent: 2,
  deleteLocalized: 1,
  batchUpdate: 1,
  movePage: 5,
  listAssets: 0,
  getAsset: 1,
  listFolder: 1,
  getFolderTree: 0,
  getAssetUsage: 1,
  uploadAsset: 1,
  importAssetUrl: 3,
  deleteAsset: 1,
  createFolder: 1,
  updateAssetMetadata: 3,
  moveAssets: 3,
  'mediaBridge.getAssetScope': 1,
  'mediaBridge.getMediaIssue': 1,
  'media.load': 1,
  'preview.open': 1,
  'site.open': 1,
  'doc.open': 1,
  'doc.close': 1,
  'doc.flush': 0,
  'conflicts.list': 1,
  'conflicts.resolve': 1,
  'pages.discard': 1,
  'snapshots.list': 1,
  'snapshots.restore': 1,
  'snapshots.read': 1,
  listPageNotes: 0,
  'pageSettings.publishDateNote': 0,
} as const satisfies Readonly<Record<FrameMethod, number>>;

const FRAME_PATH_RE = /^\/[A-Za-z0-9/_.:%-]{0,512}(\?[A-Za-z0-9_.:%=&-]{0,512})?$/;

/** Whether `path` is an editor route (`pathname + search`) the page may report or the parent may send. */
export function isFramePath(path: string): boolean {
  return FRAME_PATH_RE.test(path) && !path.includes('//');
}

/* oxlint-disable anti-slop/no-unknown-parameters -- the guards below read what arrives on the port, untyped by nature. */

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function isPreviewCapability(value: unknown): value is PreviewCapability {
  return value === 'available' || value === 'unavailable' || value === 'unknown';
}

export function isWriteRefusal(value: unknown): value is EditorWriteRefusal {
  return typeof value === 'object' && value !== null && 'reason' in value && typeof value.reason === 'string';
}

function isFieldValues(value: unknown): value is DataCollectionEntry['data'] {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnsavedDataEdit(value: unknown): value is UnsavedDataEdit {
  if (typeof value !== 'object' || value === null) return false;
  if (!('values' in value) || !isFieldValues(value.values)) return false;
  if (!('before' in value) || !isFieldValues(value.before)) return false;
  return 'etag' in value && (value.etag === null || typeof value.etag === 'string');
}

/** Whether `value` is a well-formed `data.unsaved` payload. */
export function isUnsavedData(value: unknown): value is UnsavedData {
  if (typeof value !== 'object' || value === null || !('edit' in value)) return false;
  if (!('id' in value) || typeof value.id !== 'string') return false;
  if (!('locale' in value) || typeof value.locale !== 'string') return false;
  return value.edit === null || isUnsavedDataEdit(value.edit);
}

function readLocales(value: unknown): Init['locales'] | undefined {
  if (typeof value !== 'object' || value === null || !('list' in value) || !('defaultLocale' in value))
    return undefined;
  const { list, defaultLocale } = value;
  if (!Array.isArray(list) || typeof defaultLocale !== 'string') return undefined;
  const locales = list.filter((locale): locale is string => typeof locale === 'string');
  return locales.length === list.length ? { list: locales, defaultLocale } : undefined;
}

function readInit(data: unknown): Init | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  if (!('initialPath' in data) || typeof data.initialPath !== 'string' || !isFramePath(data.initialPath)) {
    return undefined;
  }
  if (!('readOnly' in data) || !(data.readOnly === null || isWriteRefusal(data.readOnly))) return undefined;
  if (!('previewCapability' in data) || !isPreviewCapability(data.previewCapability)) return undefined;
  if (!('theme' in data) || !isThemePreference(data.theme)) return undefined;
  if (!('mediaEnabled' in data) || typeof data.mediaEnabled !== 'boolean') return undefined;
  const init: Init = {
    kind: 'init',
    initialPath: data.initialPath,
    readOnly: data.readOnly,
    previewCapability: data.previewCapability,
    theme: data.theme,
    mediaEnabled: data.mediaEnabled,
  };
  return readInitOptions(data, init);
}

/** Untrusted control-message fields consumed by the optional settings and handshake parsers. */
interface ControlMessageFields {
  kind?: unknown;
  initialPath?: unknown;
  readOnly?: unknown;
  previewCapability?: unknown;
  theme?: unknown;
  mediaEnabled?: unknown;
  locales?: unknown;
  pageConversion?: unknown;
  unsavedData?: unknown;
  protocol?: unknown;
  repo?: unknown;
  siteId?: unknown;
  code?: unknown;
  page?: unknown;
}

function readInitOptions(data: ControlMessageFields, init: Init): Init | undefined {
  // Unlike `locales`, malformed facts only cost the prompt, not the whole init.
  const pageConversion = 'pageConversion' in data ? readPageConversionFacts(data.pageConversion) : undefined;
  if (pageConversion) init.pageConversion = pageConversion;
  if ('docChannel' in data && data.docChannel === true) init.docChannel = true;
  if ('draftTools' in data && data.draftTools === true) init.draftTools = true;
  if ('hostChrome' in data && data.hostChrome === true) init.hostChrome = true;
  if ('unsavedData' in data && Array.isArray(data.unsavedData)) {
    init.unsavedData = data.unsavedData.filter(isUnsavedData);
  }
  if (!('locales' in data) || data.locales === undefined) return init;
  const locales = readLocales(data.locales);
  return locales ? { ...init, locales } : undefined;
}

/** Reads a control message off the port; `undefined` when `data` is not a well-formed one. */
export function readControlMessage(data: unknown): ControlMessage | undefined {
  if (typeof data !== 'object' || data === null || !('kind' in data)) return undefined;
  switch (data.kind) {
    case 'reinit':
      return { kind: 'reinit' };
    case 'ready':
      return { kind: 'ready' };
    case 'init':
      return readInit(data);
    case 'accepted':
      return readAccepted(data);
    case 'nack':
      return readNack(data);
    default:
      return undefined;
  }
}

function readAccepted(data: ControlMessageFields): Accepted | undefined {
  if (!('protocol' in data) || typeof data.protocol !== 'number') return undefined;
  if (!('repo' in data) || !(data.repo === null || typeof data.repo === 'string')) return undefined;
  if (!('siteId' in data) || typeof data.siteId !== 'string') return undefined;
  const accepted: Accepted = { kind: 'accepted', protocol: data.protocol, repo: data.repo, siteId: data.siteId };
  if ('reinit' in data && data.reinit === true) accepted.reinit = true;
  return accepted;
}

function readNack(data: ControlMessageFields): Nack | undefined {
  if (!('code' in data) || (data.code !== 'origin-rejected' && data.code !== 'unsupported-protocol')) return undefined;
  const nack: Nack = { kind: 'nack', code: data.code };
  return 'page' in data && typeof data.page === 'number' ? { ...nack, page: data.page } : nack;
}

/* oxlint-enable anti-slop/no-unknown-parameters */
