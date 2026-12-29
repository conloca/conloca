/* oxlint-disable no-underscore-dangle -- __UI_CONFIG__ is the existing browser-global compatibility contract read by embedded hosts. */
import type { ContentAPIClient, EditorDataBindings, PageStatus } from '@conloca/content-api-client';
import type { QueryClientConfig } from '@tanstack/react-query';
import type { PageConversionFacts } from './convert-pages.js';
import type { DraftToolsHost } from './draft-tools.js';
import type { MediaLoadInput, PreviewOpenResult, UnsavedDataEdit } from './frame/protocol.js';
import type { DocChannel } from './live/doc-channel.js';
import type { MediaBridge } from './media/types.js';

export interface TemplateConfig {
  label: string;
  component: string;
  pathPrefix?: string;
  description?: string;
}

/**
 * Does the site serve draft preview?
 *
 * `'unknown'` is not a failure — it means nobody has established the answer
 * yet, and every consumer must behave exactly as it did before this existed.
 * Only a definitive `'unavailable'` may take a control away from the user.
 */
export type PreviewCapability = 'available' | 'unavailable' | 'unknown';

/** A preview URL or a request refusal. Only explicit capability values establish a site verdict. */
export type OpenPreviewResult =
  | {
      ok: true;
      url: string;
      /** Missing or undefined means unknown, including legacy custom adapters. */
      previewCapability?: Exclude<PreviewCapability, 'unavailable'>;
    }
  | {
      ok: false;
      reason: 'not-deployed';
      /** A request explanation for the caller, including inconclusive address or probe failures. */
      message: string;
      /** Only unavailable is definitive; omitted, undefined and unknown preserve the previous verdict. */
      previewCapability?: Exclude<PreviewCapability, 'available'>;
    }
  | {
      ok: false;
      reason: 'not-allowed';
      /** The request is restricted in this session; retrying cannot establish a different site verdict. */
      message: string;
      previewCapability?: 'unknown';
    };

/**
 * Why the editor refuses to write, in the words of the person editing.
 *
 * It is an OBJECT rather than a `readOnly: boolean` because a control that
 * dies without saying why is the worst thing this seam could produce: the
 * reader is left with an editor that silently eats their work and no idea
 * what to do about it. A refusal that carries no reason is therefore not
 * representable, and the reason MUST name the recovery — cms-spa has no
 * route vocabulary of its own, so the embedding host writes the sentence.
 */
export interface EditorWriteRefusal {
  readonly reason: string;
}

/**
 * Whether the editor may write, as a value the caller has to take apart.
 *
 * A union rather than a flag: the reason is reachable ONLY after narrowing
 * `writable`, so a consumer cannot read the capability and forget the
 * explanation, and cannot treat an unhandled case as permission.
 */
export type EditorWriteAccess =
  | { readonly writable: true }
  | { readonly writable: false; readonly refusal: EditorWriteRefusal };

export interface UIConfig {
  basename?: string;
  apiBaseUrl?: string;
  /** Whether the site serves the CMS component render endpoint. Defaults to true. */
  renderEndpoint?: boolean;
  siteBaseUrl?: string; // Base URL for the site (e.g., '/docs' or 'https://example.com/docs')
  /** How the site's page addresses must end where its server refuses the other form, as Astro's dev server does. */
  siteTrailingSlash?: 'always' | 'never';
  enableDevtools?: boolean;
  queryClientOptions?: QueryClientConfig;
  /**
   * Optional content client supplied by an embedding host. When absent,
   * CmsSpaApp creates the default ContentAPIClient from `apiBaseUrl`.
   */
  contentClient?: ContentAPIClient;
  /** Absolute path to project root (for "Open in Editor" links) */
  projectRoot?: string;
  /** Relative path to schemas file (e.g., './src/schemas.ts') */
  schemasPath?: string;
  /** Logical site in sites.json that the local editor is serving. */
  contentSite?: string;
  /** Page creation templates */
  templates?: Record<string, TemplateConfig>;
  /** Optional display labels for page statuses; domain values and filtering stay unchanged. */
  pageStatusLabels?: Partial<Record<PageStatus, string>>;
  /**
   * The site's supported locales. Comes from the top-level `locales`
   * option on `conlocaCMS({...})` (which can be derived from
   * `localesFromAstroI18n` / `localesFromStarlight`). When absent the
   * dialog falls back to a single English locale and hides the locale
   * field entirely.
   */
  locales?: { list: string[]; defaultLocale: string };
  /**
   * The site's routing data bindings, which the page editor builds each
   * page's data context from so blocks resolve against the same collections
   * and page feed as on the published page. conlocaCMS fills it, and a host
   * app can pass the bindings in later with {@link setDataBindings}; without
   * them blocks resolve with no context.
   */
  dataBindings?: EditorDataBindings;
  /**
   * When true, cms-spa is embedded in a host app that already owns
   * identity, account, and site-state UI. The sidebar
   * suppresses widgets that would compete with the host (UserAvatar,
   * GitStatusPanel) and lets the host's chrome show through. The document
   * editors also leave Cmd/Ctrl+S to the host (a host that binds it calls
   * `flushOpenEditor` first), while their visible Save buttons stay: the
   * editor's Save and any save action the host offers are different actions.
   * Default false: cms-spa runs as the whole page (astro-cms, dev-entry).
   */
  hosted?: boolean;
  /**
   * When true, document editors hide their Save control entirely on top
   * of releasing Cmd/Ctrl+S — for hosts whose chrome is the only save
   * affordance. Host apps that show the editor should prefer plain
   * `hosted`, which keeps the in-editor Save button visible.
   * Default false keeps the standalone editor's Save unchanged.
   */
  hideEditorSave?: boolean;
  /**
   * When true, the embedding shell shows the page editor's header actions (Preview, locale, page settings, close,
   * draft actions) in its own toolbar through `chrome.*` frame events, so the page editor renders no header of its
   * own; its Save stays in a row above the canvas. Puck's Publish and the canvas theme toggle go, and the canvas
   * follows the admin theme. The right panel shows only while a block is selected. Default false keeps the header.
   */
  embeddedChrome?: boolean;
  /**
   * Bridge a host app installs to surface extra per-asset media
   * metadata (e.g. branch-vs-published scope) in cms-spa's media
   * surfaces. cms-spa's renderer-neutral `AssetEntry` does NOT
   * carry that metadata because astro-cms on its own has no notion
   * of branch-only assets. Surfaces consult the bridge through a
   * TanStack-wrapped hook (`useAssetScope` in `media/use-asset-scope.ts`)
   * so per-asset lookups cache cleanly.
   *
   * Optional in `UIConfig` — when absent, AssetCard /
   * AssetDetailSidebar skip the scope pill entirely. This keeps
   * astro-cms standalone working unchanged.
   */
  mediaBridge?: MediaBridge;
  /**
   * Base path the media surfaces build thumbnail URLs against
   * (`buildAssetServeUrl(assetsBasePath, folder, filename)`). A host
   * passes its own base here when it serves media somewhere other than
   * the `/__cms/api/assets/serve` default; astro-cms passes the one under
   * the route it mounts the CMS at. When absent, `MediaPage`/`ImagePicker`
   * pass `undefined` and `AssetCard`/`AssetDetailSidebar` keep their
   * literal default.
   */
  assetsBasePath?: string;
  /**
   * Base the STORED asset reference is built on (`buildAssetRef(folder,
   * filename)`) — the sibling of `assetsBasePath`, and deliberately a
   * different thing: `assetsBasePath` is where the editor READS draft bytes,
   * this is what the reference in the saved content SAYS.
   *
   * astro-cms injects the URL where the site serves its media folder, derived
   * from `assetsPath`, the resolved publicDir and the site's base path, so the
   * stored string is the URL the published page loads. It is empty when the
   * media folder is publicDir itself on a site served at the root. A host that
   * injects nothing gets `/assets`.
   */
  assetRefBase?: string;
  /**
   * Draft preview: a host returns a preview URL for the current page path.
   * When set, the editor Preview button calls this instead of bare `buildUrl`
   * (live site). The standalone astro-cms editor leaves it unset.
   *
   * Returns a result for an explained request refusal, including pending address confirmation.
   * Only explicit previewCapability establishes a site verdict; legacy missing proof is unknown.
   * Unexpected transport or protocol failures still throw.
   */
  openPreview?: (input: { path: string }) => Promise<OpenPreviewResult | PreviewOpenResult>;
  /**
   * Who opens the preview tab. Default `'editor'`. With `'parent'` the parent
   * frame opens the tab during the click, so the editor opens none and only
   * asks through `openPreview`.
   */
  previewTab?: 'editor' | 'parent';
  /**
   * Opens the published page at `path` from outside the editor frame, so the
   * tab is not born inside a sandboxed frame. Without it the editor keeps
   * `window.open`. Whoever opens the tab explains a blocked popup, so the
   * editor only waits for the request to settle.
   */
  openSiteUrl?: (input: { path: string }) => Promise<void>;
  /**
   * Whether the site actually serves draft preview.
   * `'unknown'` (the default) means not established yet and the editor leaves
   * the control enabled — `openPreview` is the authoritative gate. Only a
   * definitive `'unavailable'` disables it.
   */
  previewCapability?: PreviewCapability;
  /**
   * Present when the editor must render its content but refuse every write
   * — when the app that embeds the editor has decided that this account may
   * not change content right now. ABSENT is the only way to say "writable":
   * there is no `false`, so the seam cannot be half-set.
   *
   * Deliberately NOT a blanket "hide the editor": the person editing still
   * sees everything they would get back by regaining write access, and the
   * published site is unaffected either way. Reads keep working; every write
   * is refused with {@link EditorWriteRefusal.reason}.
   */
  readOnly?: EditorWriteRefusal;
  /**
   * Path the MDX sandbox frame loads from. An editor page that ships its own
   * static copy of the frame sets it; default `SANDBOX_FRAME_PATH`.
   */
  sandboxFramePath?: string;
  /**
   * The site's `editorCSS` text, appended after the MDX canvas styles so it
   * wins. An editor page that loads it at run time sets it; otherwise the
   * build's copy applies.
   */
  editorCss?: string;
  /**
   * Loads the bytes of a media file. When set, media surfaces never hand media
   * URLs to `<img>`; they show object URLs of the loaded bytes. Draft addresses
   * (`/api/v1/assets/serve/<path>`) load through it from `serve` and show a
   * transparent placeholder until their bytes arrive.
   */
  loadMedia?: (input: MediaLoadInput) => Promise<Blob>;
  /**
   * Set by a parent frame: the editor routes in memory and reports each route
   * to it. It also marks the editor as running in a parent frame, where the
   * dev-server endpoints do not exist.
   */
  memoryRouter?: MemoryRouterConfig;
  /**
   * Set by the workspace editor around the framed editor or by the local
   * integration; absent means the editor does not offer page conversion.
   */
  pageConversion?: PageConversionFacts;
  /** The parent carries co-edited docs; absent, the editors keep their save path. */
  docChannel?: DocChannel;
  /**
   * Set by a parent frame, which keeps what a data entry's form holds unsaved while this page may be replaced: `set`
   * reports it (null: nothing any more), `get` answers what an earlier page left. Absent, it goes with the page.
   */
  unsavedData?: {
    get(id: string, locale: string): UnsavedDataEdit | null;
    set(id: string, locale: string, edit: UnsavedDataEdit | null): void;
  };
  /** Set by a host that serves draft tools (conflicts, discard, earlier versions); absent, the editor offers none. */
  draftTools?: DraftToolsHost;
  /** Set by a host that explains when a dated page goes live: the note page settings shows under the publish dates. */
  publishDateNote?: () => Promise<string | null>;
  /** The site the editor's pages belong to, which the draft tools' page refs name; without it they offer nothing. */
  siteId?: string;
}

/** How the editor routes when a parent frame owns the address bar. */
export interface MemoryRouterConfig {
  /** The editor route to open first, `pathname + search`. */
  initialPath: string;
  /** Called with each route the editor commits, `pathname + search`. */
  onNavigate(path: string, replace: boolean): void;
  /** Listens for routes the parent asks for; returns the function that stops listening. */
  subscribe(navigate: (path: string) => void): () => void;
}

/** Whether the editor runs inside a parent frame (see `UIConfig.memoryRouter`). */
export function inEditorFrame(config: UIConfig = getUIConfig()): boolean {
  return config.memoryRouter !== undefined;
}

const defaultConfig: UIConfig = {
  basename: '/__cms',
  apiBaseUrl: '/__cms/api',
  siteBaseUrl: '', // No base URL by default (site at root)
  enableDevtools: false,
  queryClientOptions: {
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60 * 5, // 5 minutes
        retry: 1,
      },
    },
  },
};

declare global {
  interface Window {
    __UI_CONFIG__?: UIConfig;
  }
}

let config: UIConfig = { ...defaultConfig };
const developmentConfigs = new WeakMap<UIConfig, UIConfig>();

/** Fired on window when configuration is installed or a live editor setting changes. */
export const EDITOR_CONFIG_CHANGED_EVENT = 'conloca:editor-config-changed';

export function configureUI(options: Partial<UIConfig>) {
  if (options.draftTools && !options.siteId)
    throw new Error('configureUI: draftTools needs siteId, the site its pages are in.');
  // `readOnly` survives a reinstall unless the caller states a new answer.
  //
  // Every other field here describes ONE workspace, and a host app runs
  // `configureUI` again whenever it switches workspace. The write grant does
  // not: it is an account-level fact whose lifetime spans every workspace in
  // the org. Rebuilding the config from `defaultConfig` would quietly hand
  // writes back to a read-only account on the next branch switch — a silent
  // re-grant nobody would see in review. `in` rather than `!== undefined`, so
  // an explicit `{ readOnly: undefined }` still clears it.
  const readOnly = 'readOnly' in options ? options.readOnly : config.readOnly;
  config = { ...defaultConfig, ...options, readOnly };

  // Make it available globally for the runtime
  if (typeof window !== 'undefined') {
    window.__UI_CONFIG__ = config;
    window.dispatchEvent(new Event(EDITOR_CONFIG_CHANGED_EVENT));
  }
}

/**
 * Install (or clear, with `null`) the editor's read-only refusal after
 * `configureUI` has run — the same post-configure swap point as
 * {@link setSiteBaseUrl}, and the one a host app uses, because whether the
 * account may write can arrive over the network long after the synchronous
 * mount config is installed.
 *
 * `null` CLEARS, and clearing has to be as easy as setting: an account that
 * regains write access gets its editor back as soon as the host app says so,
 * without a reload.
 */
export function setEditorReadOnly(readOnly: EditorWriteRefusal | null) {
  const next = readOnly ?? undefined;
  config.readOnly = next;
  if (typeof window === 'undefined') return;
  // The runtime mirror `getUIConfig` reads from.
  const runtimeConfig = window.__UI_CONFIG__;
  if (runtimeConfig) runtimeConfig.readOnly = next;
  window.dispatchEvent(new Event(EDITOR_CONFIG_CHANGED_EVENT));
}

/** Install (or clear, with `null`) the page conversion facts after `configureUI`, like {@link setEditorReadOnly}. */
export function setPageConversion(facts: PageConversionFacts | null) {
  const next = facts ?? undefined;
  config.pageConversion = next;
  if (typeof window === 'undefined') return;
  const runtimeConfig = window.__UI_CONFIG__;
  if (runtimeConfig) runtimeConfig.pageConversion = next;
  window.dispatchEvent(new Event(EDITOR_CONFIG_CHANGED_EVENT));
}

/**
 * Override the rendered-site root after `configureUI` has run. A host may know
 * the site URL only AFTER `configureUI` has run, so it passes that URL in
 * here — the same post-configure swap point `setPuckConfig` / `setSiteStyles`
 * use. `buildSiteUrl` reads the live value, so the editor "Preview" action
 * opens the site rather than the editor origin. No-op-safe: writes both the
 * module-level config and the window global `getUIConfig` reads from.
 */
export function setSiteBaseUrl(siteBaseUrl: string) {
  config.siteBaseUrl = siteBaseUrl;
  if (typeof window !== 'undefined' && window.__UI_CONFIG__) {
    window.__UI_CONFIG__.siteBaseUrl = siteBaseUrl;
  }
}

/**
 * Override the preview capability after `configureUI` has run — the same
 * post-configure swap point as {@link setSiteBaseUrl}, and passed in by the
 * host the same way.
 *
 * RESET to `'unknown'` when the host has no answer yet: this config is a
 * process-wide global, so without the reset an earlier `'unavailable'` would
 * carry over to a site that previews perfectly well, and silently disable a
 * working button.
 */
export function setPreviewCapability(previewCapability: PreviewCapability) {
  config.previewCapability = previewCapability;
  if (typeof window === 'undefined') return;
  // The runtime mirror `getUIConfig` reads from.
  const runtimeConfig = window.__UI_CONFIG__;
  if (runtimeConfig) runtimeConfig.previewCapability = previewCapability;
  window.dispatchEvent(new Event(EDITOR_CONFIG_CHANGED_EVENT));
}

/**
 * Override the page-creation templates after `configureUI` has run — the same
 * post-configure swap point as {@link setSiteBaseUrl}, passed in by a host once
 * it knows the templates.
 *
 * Replaced WHOLESALE on every call, and `undefined` clears: the config is a
 * process-wide global, so a site without templates must not inherit the
 * previous site's create-page dropdown.
 */
export function setTemplates(templates?: Record<string, TemplateConfig>) {
  config.templates = templates;
  if (typeof window === 'undefined') return;
  const runtimeConfig = window.__UI_CONFIG__;
  if (runtimeConfig) runtimeConfig.templates = templates;
}

/**
 * Override the site's data bindings after `configureUI` has run — the same
 * post-configure swap point as {@link setTemplates}, passed in by a host once
 * it knows the bindings.
 *
 * Replaced WHOLESALE on every call, and `undefined` clears: the config is a
 * process-wide global, so a site without bindings must not build its pages'
 * data context from the previous site's routes.
 */
export function setDataBindings(dataBindings?: EditorDataBindings) {
  config.dataBindings = dataBindings;
  if (typeof window === 'undefined') return;
  const runtimeConfig = window.__UI_CONFIG__;
  if (runtimeConfig) runtimeConfig.dataBindings = dataBindings;
}

export function pageStatusLabel(status: PageStatus, fallback: string = status): string {
  return getUIConfig().pageStatusLabels?.[status] ?? fallback;
}

export function getUIConfig(): UIConfig {
  if (typeof window === 'undefined') {
    return config;
  }

  // Check if already configured via global
  if (window.__UI_CONFIG__) {
    return window.__UI_CONFIG__;
  }

  // For development mode, auto-configure. `readOnly` is carried across
  // because it is the one field here that is NOT a property of this page's
  // workspace: dropping it would re-grant writes to a refused account.
  if (window.location.pathname === '/') {
    // Keep this derived config's client lifetime stable across parent renders, and isolate every reinstall.
    const developmentConfig = developmentConfigs.get(config) ?? {
      ...defaultConfig,
      basename: undefined,
      enableDevtools: true,
    };
    developmentConfig.readOnly = config.readOnly;
    developmentConfigs.set(config, developmentConfig);
    return developmentConfig;
  }

  return config;
}

/**
 * The route the CMS is mounted at, without a trailing slash. The integration
 * serves the editor's own endpoints — styles, content wrapper, component
 * render, registry — under `<route>/api`, so a site that moves the CMS off
 * `/__cms` moves them with it.
 */
export function getCmsRoute(): string {
  return (getUIConfig().basename ?? '/__cms').replace(/\/+$/, '');
}

/** The site path a fragment previews at: the bindings' route, else the build's define, else `/`. */
export function fragmentPreviewPathname(): string {
  return getUIConfig().dataBindings?.fragmentPreviewRoute ?? import.meta.env.CONLOCA_FRAGMENT_PREVIEW_ROUTE ?? '/';
}
