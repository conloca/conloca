import { DEFAULT_MAX_FILE_SIZE, useUploadAsset } from '@conloca/content-api-client';
import { BaseMDXEditor, type BaseMDXEditorProps } from '@conloca/mdx';
// The editor stylesheet; it pulls MDXEditor's own sheet in first. Position
// would not decide the cascade anyway: MDXEditor injects its CSS-module
// styles when it mounts, so they land later in the document either way.
// `editor-styles.css` wins by specificity instead — it chains
// `.conloca-prose` for (0,2,0) against MDXEditor's (0,1,0).
import '@conloca/mdx/style.css';
import type { JsxComponentDescriptor, MDXEditorMethods, RealmPlugin } from '@mdxeditor/editor';
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { uploadingPictures } from '../../editor-flush.js';
import { useTheme } from '../../hooks/useTheme.js';
import { buildUploadFormData } from '../../hooks/useUpload.js';
import { type HostColumn, type NoLook, useProbedHostStyles } from '../../host-style-probe.js';
import { holdsUnfinishedPicture } from '../../live/pasted-pictures.js';
import { isJsxDescriptor, toJsxComponentDescriptor, useMdxComponents } from '../../mdx-components.js';
import { prepareImageUpload } from '../../media/prepare-image-upload.js';
import { BROWSER_LISTS_AND_LINKS_CSS, deriveProseSurfaceStyles } from '../../prose-surface-css.js';
import { setSelectedBlock } from '../../selected-block.js';
import { useSiteRender } from '../../site-render.js';
import {
  type SiteStyles,
  useEditorStyles,
  useFetchedHostWrappers,
  useFetchedSiteStyles,
  useInjectHostStyles,
  useSiteStyles,
} from '../../site-styles.js';
import { getUIConfig, inEditorFrame } from '../../ui-config.js';
import { assetRefOf } from '../../utils/asset-url.js';
import { bodySyncPlugin } from './body-sync-plugin.js';
import { breakTagPlugin } from './break-tag-plugin.js';
import { documentFormattingPlugin } from './document-formatting-plugin.js';
import { DRAFT_IMAGE_PLACEHOLDER, draftImagePreview } from './draft-media-config.js';
import { FragmentBlockTypeSelect, fragmentBlockEnterPlugin } from './FragmentBlockTypeSelect.js';
import { FragmentComponentBlock } from './FragmentComponentBlock.js';
import { GenericBlock } from './GenericBlock.js';
import { hostWrapperPlugin } from './host-wrapper-plugin.js';
import { ImagePickerDialog } from './ImagePickerDialog.js';
import { inlineStylePlugin } from './inline-style-plugin.js';
import { InsertMdxComponentButton } from './insert-menu/InsertMdxComponentButton.js';
import { mdxComponentsPlugin } from './insert-menu/mdx-components-plugin.js';
import { jsxLayoutPlugin } from './jsx-layout-plugin.js';
import { nestedCaretPlugin } from './nested-caret-plugin.js';
import { newerText } from './newer-text.js';
import { FragmentModeContext, offeredMdxComponents } from './offered-mdx-components.js';
import { oneLineTextPlugin } from './one-line-text-plugin.js';
import { pastedPicturesPlugin } from './pasted-pictures-plugin.js';
import { pastedTablesPlugin } from './pasted-tables-plugin.js';
import { softBreakPlugin } from './soft-break-plugin.js';
import { wordPastePlugin } from './word-paste-plugin.js';

const EDITOR_CSS: string = import.meta.env.CONLOCA_EDITOR_CSS || '';

/**
 * What the canvas shows for an image. The site does not serve branch drafts: draft images show their loaded bytes, draft
 * addresses a placeholder until then. A pasted picture that is not uploaded shows the placeholder too, named by its
 * fragment for main.css, which draws a box with words around it.
 */
async function imagePreview(src: string): Promise<string> {
  if (!holdsUnfinishedPicture(src)) return draftImagePreview(src);
  return `${DRAFT_IMAGE_PLACEHOLDER}#${uploadingPictures.has(src) ? 'uploading' : 'missing'}-picture`;
}

/** The widest text the editor shows on its own: main.css's 72rem column less the padding in it. */
const EDITOR_COLUMN = 1080;

/**
 * Gives the text the page's column. The editor's side space (4.5rem in all) moves outside the copy of the site's
 * wrapper, which is then as wide as the column and its own padding: the site's max-width on it may or may not count
 * that padding, and the editor's reset hides which. The fixed side margins of the site's blocks become side space of
 * the column, so they are not taken off it again. Focus mode keeps its 43.5rem where the column is wider.
 */
function columnStyles({ width, margins, css }: HostColumn): string {
  const start = Math.max(0, margins.start);
  const end = Math.max(0, margins.end);
  const box = `${width + start + end}px`;
  const area = '.conloca-mdx-editor-surround .mdxeditor-rich-text-editor';
  const root = `${area} .mdxeditor-root-contenteditable`;
  return `${area} { padding-inline: 2.25rem; }
${area} > * { display: block; width: fit-content; max-width: 100%; margin-inline: auto; }
body ${root} { width: ${box}; max-width: 100%; padding-inline: ${start}px ${end}px; }
body.mdxeditor-focus-mode ${root} { width: min(${box}, 43.5rem); }
${root} [class*="_contentEditable_"].conloca-prose--editor { padding-inline: 0; }
${css}`;
}

export interface CMSMDXEditorProps
  extends Omit<
    BaseMDXEditorProps,
    | 'blockTypeSelect'
    | 'disableImageSettingsButton'
    | 'extraToolbarItems'
    | 'imageDialog'
    | 'imageUploadHandler'
    | 'insertButtons'
    | 'jsxComponentDescriptors'
    | 'markdownOnly'
  > {
  /**
   * Route URL whose styles should be applied in the editor (eg `/getting-started/`).
   * When set, the editor fetches the host's real CSS for that route from
   * the CMS integration's `/api/styles` endpoint and injects it. Falls back
   * to the static `editorStyles` registry if unset or the fetch fails.
   * `null` while the route is still being looked up: no look is loaded until it is known.
   */
  previewRouteUrl?: string | null;
  /**
   * Edit a fragment: offer only the site's fragment vocabulary, render each component with the site's own component
   * while typing (no `/api/render`), and insert components without imports.
   */
  fragment?: boolean;
  /** Take the look this fragment has on the `previewRouteUrl` page, instead of the look of that page's first one. */
  fragmentId?: string | undefined;
  /** Use the chosen page's first content element, whether or not it shows this fragment. */
  namedLook?: boolean;
  /** The requested look is unavailable, and why. */
  onNoLook?: (reason: NoLook) => void;
  /** Native pages share the fragment vocabulary, never the documentation renderer's imports. */
  nativeDocument?: boolean;
  /**
   * Counts the newer versions of the text, such as one another program changed. The editor reads `value` as it mounts and
   * when this count changes: it then shows `value` in place, the author's caret, selection and view kept.
   */
  textVersion?: number;
}

export const CMSMDXEditor = forwardRef<MDXEditorMethods, CMSMDXEditorProps>(
  (
    {
      previewRouteUrl,
      fragment = false,
      fragmentId,
      namedLook = false,
      onNoLook,
      nativeDocument = false,
      textVersion = 0,
      ...props
    },
    ref,
  ) => {
    const siteComponents = fragment || nativeDocument;
    const uploadAsset = useUploadAsset();
    const { vocabulary } = useSiteRender();
    const registered = useMdxComponents();
    const registeredMdxComponents = useMemo(
      () => offeredMdxComponents(registered, siteComponents ? vocabulary : undefined),
      [registered, siteComponents, vocabulary],
    );
    // Style injection has two paths:
    //
    // 1. `useFetchedSiteStyles(previewRouteUrl)` — auto-discovery. When a
    //    route URL is provided, ask the integration for that route's full
    //    effective CSS (Tailwind, theme, scoped styles) so the editor
    //    matches the published page without the host curating a list.
    // 2. `useEditorStyles()` — the original, manually-configured narrow path.
    //    Fallback when no route URL is available or the fetch fails.
    //
    // Full host CSS must stay inside the editor surface. Site styles often
    // contain bare `h1`, `button`, and Tailwind reset rules that would otherwise
    // restyle the admin header and any host app around it.
    //
    // Inside a parent frame the dev-server endpoints do not exist, so the
    // probe's load of the real page stands in for them (see `routeStyles`).
    // It does for one fragment's look too: the endpoints answer for the whole
    // page, whether or not it shows the fragment.
    const fromProbe = inEditorFrame() || fragmentId !== undefined || namedLook;
    const devServerRouteUrl = fromProbe ? undefined : (previewRouteUrl ?? undefined);
    const fetchedStyles = useFetchedSiteStyles(devServerRouteUrl);
    const staticEditorStyles = useEditorStyles();
    // Probe the host's computed styles for each prose tag from the
    // actual live page and synthesize a stylesheet scoped to the
    // editor's contenteditable. This catches what the wrapper auto-
    // copy misses: utility-class-styled elements (Tailwind utility-
    // first), inline `style` attributes, and any other styling that
    // resolves to computed values but isn't reachable via a wrapper-
    // and-descendant cascade. The probe takes the discovered wrapper
    // class so it queries the same element inside the iframe — avoids
    // duplicate find-wrapper logic. `prose` is false while the probe is in
    // flight AND when the page has no content element to measure; gate
    // fallbacks on `settled` too, or the derived tier paints first and flips
    // when the probe lands.
    // Discover the host page's content-root shape (eg `<article class="card">`
    // on Starlight) AND its code-block chrome wrapper (eg `<div class=
    // "expressive-code">`). The editor wraps its contenteditable in a clone
    // of `content` via `hostWrapperPlugin`, so host CSS paints the prose
    // surface naturally. It also threads `codeBlock` through to the
    // code-block frame component (in @conloca/mdx) so it can carry the host's
    // code-block classes and inherit the host's code-block CSS the same way.
    const fetchedWrappers = useFetchedHostWrappers(devServerRouteUrl);
    // Editor and published page maintain independent theme preferences
    // (CMS SPA → `conloca-theme`; Starlight → `starlight-theme`). The
    // probe needs to capture styles in the EDITOR's current scheme, not
    // the published page's, so we pass our resolved theme through. When
    // the user toggles theme inside the editor, the hook's dep on
    // `theme` re-runs the probe and the new computed values land.
    const { resolvedTheme } = useTheme();
    const probe = useProbedHostStyles(
      previewRouteUrl,
      fromProbe ? null : (fetchedWrappers.content?.className ?? null),
      {
        theme: resolvedTheme,
        discover: fromProbe,
        fragmentId,
        namedLook,
      },
    );
    const { css: probedStyles, prose: probedProse, settled: probeSettled, noLook } = probe;
    useEffect(() => {
      if (noLook) onNoLook?.(noLook);
    }, [noLook, onNoLook]);
    // Timing marks for scripted page-open runs: mounted with the loaded text, then first styled.
    useEffect(() => {
      performance.mark('cms:page-content-shown');
    }, []);
    const styledMarked = useRef(false);
    useEffect(() => {
      if (!probeSettled || styledMarked.current) return;
      styledMarked.current = true;
      performance.mark('cms:mdx-page-styled');
    }, [probeSettled]);
    // The route's own CSS and wrappers: from the dev endpoints locally, from the
    // page the probe loaded otherwise.
    const routeStyles = fromProbe ? probe.styles : fetchedStyles;
    const hostWrappers = fromProbe ? probe.wrappers : fetchedWrappers;
    // First tier with content wins: live discovery, then the manually-configured
    // path.
    const activeStyles = routeStyles.length > 0 || (namedLook && !noLook) ? routeStyles : staticEditorStyles;
    // The editor mounts directly in the parent SPA's React tree, so the broad
    // stylesheet is confined to `.conloca-mdx-editor-surround` below. The
    // content still receives the site's complete cascade while adjacent admin
    // chrome keeps its own tokens and utilities.
    //
    // The host can also append raw CSS via the integration's `editorCSS`
    // option (see `ConlocaCMSOptions`) — concatenated AFTER auto-
    // discovered styles so it sits later in the same cascade layer and
    // wins on tie-breaks. Empty string when the host didn't set it; no
    // marker `<style>` is emitted for the no-op case.
    const editorCss = getUIConfig().editorCss ?? EDITOR_CSS;
    const styleStack = useMemo<SiteStyles>(
      () => (editorCss ? [...activeStyles, editorCss] : activeStyles),
      [activeStyles, editorCss],
    );
    // Only the page the fragment was opened from, or a preview page the site chose, has a say in the column; the
    // build's `/` default does not.
    const column =
      fragment && (namedLook || fragmentId !== undefined || getUIConfig().dataBindings?.fragmentPreviewRoute)
        ? probe.column
        : null;
    const probedStack = useMemo<SiteStyles>(() => {
      const stack = probedStyles ? [probedStyles] : [];
      if (probeSettled && !probedProse) stack.push(BROWSER_LISTS_AND_LINKS_CSS);
      if (column && column.width < EDITOR_COLUMN) stack.push(columnStyles(column));
      return stack;
    }, [probedStyles, probedProse, probeSettled, column]);
    // Injected here, AFTER the probe has been read, so the bridge inside this
    // hook can be gated on it. Head order is unchanged: this tier still lands
    // before `conloca-host-defaults` below, and the two never compete anyway —
    // this one is layered, that one deliberately is not.
    //
    // `bridgeHostVars` is the gate. Both this bridge and the probe publish the
    // same `--conloca-host-*` typography contract, and this one writes inline
    // properties on `<html>` while the probe emits a `:root` rule — so without
    // the gate the bridge would outrank the probe purely because inline beats a
    // stylesheet. The probe reads the REAL rendered page; it must win wherever
    // it works, which is every editor served by the site's dev server. The bridge
    // is the fallback where the probe cannot run at all (a site on a different
    // origin from the editor, or a production build with no dev server).
    useInjectHostStyles('conloca-host-preview', styleStack, {
      scopeSelector: '.conloca-mdx-editor-surround',
      // Fallback bridge only after the probe has settled without prose. While
      // the probe is in flight, leave the contract unset rather than publishing
      // derived vars that the probe will immediately overwrite.
      bridgeHostVars: probeSettled && !probedProse,
    });
    useInjectHostStyles('conloca-host-defaults', probedStack, { layered: false });
    // Production styles tier: prose-safe rules derived from the siteStyles
    // registry (the siteStyles option's CSS) plus a paper base. Fallback ONLY —
    // when the discovery endpoint delivered (dev server), this stays empty so
    // discovery-styled surfaces keep their host-painted look, paper included.
    // Unlayered for the same reason as the probe stack: the editor's default
    // prose scale is unlayered and would beat any layered override.
    const siteStyles = useSiteStyles();
    const proseSurface = useMemo<SiteStyles>(
      // Derived from the siteStyles registry, the host CSS the surface shows.
      //
      // It must run ALONGSIDE the layered host CSS, not instead of it. That CSS is
      // injected into a cascade LAYER, the editor's default prose scale is
      // unlayered, and layered always loses to unlayered — so the layered tier
      // alone cannot restore heading metrics. This tier is the prose-scoped subset that is safe to
      // inject unlayered, which is what actually beats the defaults. Live
      // discovery is the exception: it ships the computed-style probe, itself
      // unlayered and better at the same job.
      //
      // The discovered wrapper class goes in as a second scope root. Host themes
      // scope prose to their OWN wrapper class (`.sl-markdown-content`), never to
      // `.conloca-prose`, so filtering on the Conloca class alone yielded an
      // empty tier on every real site. `hostWrapperPlugin` renders a clone of
      // that wrapper around the contenteditable, so those selectors match here.
      // Gated on the probe as well as on live discovery. Both this tier and the
      // probe inject UNLAYERED, and for a heading they land on equal specificity
      // — `.conloca-prose--editor h2` (0,1,1) against
      // `.sl-markdown-content h2:not(:where(…))` (0,1,1), since `:not(:where())`
      // contributes nothing — so whichever is later in head order wins, and that
      // is this tier. Without this gate a working probe would be a measurable
      // no-op wherever a host sets siteStyles.
      //
      // `probeSettled` is the load-bearing half of the gate. `!probedProse`
      // alone is true on the initial render (probe still in flight) AND after a
      // definitive empty failure, so gating only on that paints this tier
      // first, then tears it down when the probe lands — a visible flash on
      // every editor open that relies on siteStyles. Hold the tier
      // until the probe has resolved once; only then, if it settled empty, fill in
      // with derived rules.
      () =>
        routeStyles.length === 0 && probeSettled && !probedProse
          ? deriveProseSurfaceStyles(siteStyles, hostWrappers.content?.className)
          : [],
      [routeStyles, probeSettled, probedProse, siteStyles, hostWrappers],
    );
    useInjectHostStyles('conloca-prose-surface', proseSurface, { layered: false });
    // Recompose the plugins list whenever the wrappers change so the plugin
    // re-runs its `update` and the wrapper component refreshes inside the
    // editor. The hostWrapperPlugin's renderers read reactively from their
    // own Cells, so we DON'T need to remount the entire editor for this.
    // The caller's plugins (co-editing) come after the editor's own.
    const [newer] = useState(newerText);
    const extraPlugins = useMemo<RealmPlugin[]>(
      () => [
        jsxLayoutPlugin(),
        mdxComponentsPlugin({ fragment: siteComponents }),
        softBreakPlugin(),
        breakTagPlugin(),
        inlineStylePlugin(),
        wordPastePlugin(),
        pastedTablesPlugin({ markdownOnly: nativeDocument }),
        oneLineTextPlugin({ markdownOnly: nativeDocument }),
        ...(nativeDocument ? [documentFormattingPlugin()] : []),
        pastedPicturesPlugin(),
        ...(siteComponents ? [fragmentBlockEnterPlugin()] : []),
        bodySyncPlugin(),
        nestedCaretPlugin(),
        newer.plugin,
        hostWrapperPlugin({ wrapper: hostWrappers.content, codeBlockWrapper: hostWrappers.codeBlock }),
        ...(props.extraPlugins ?? []),
      ],
      [siteComponents, nativeDocument, newer, hostWrappers, props.extraPlugins],
    );
    const editorRef = useRef<MDXEditorMethods | null>(null);
    const setEditor = useCallback(
      (editor: MDXEditorMethods | null) => {
        editorRef.current = editor;
        if (typeof ref === 'function') ref(editor);
        else if (ref) ref.current = editor;
      },
      [ref],
    );
    const shownVersion = useRef(textVersion);
    // Counts the times the editor was mounted again to show a text.
    const [mounts, setMounts] = useState(0);
    const { value, onChange } = props;
    // The text that was opened or last shown in its place: what the Diff view compares with, unless told otherwise.
    const [opened, setOpened] = useState(value);
    useLayoutEffect(() => {
      if (shownVersion.current === textVersion) return;
      shownVersion.current = textVersion;
      // Before the next key, but after React's commit: the editor renders its blocks synchronously.
      queueMicrotask(() => {
        const editor = editorRef.current;
        if (!editor) return;
        setOpened(value);
        if (newer.show(editor, value)) {
          // As at the mount, the editor's own form of the text is no edit.
          onChange(editor.getMarkdown(), true);
          return;
        }
        // Only a text on screen may count as saved: a caret that jumps is better than a text that the next save undoes.
        setSelectedBlock(null);
        // At once: a key that reached the old text would make it the content again, under the newer version's etag.
        flushSync(() => setMounts((count) => count + 1));
      });
    }, [textVersion, value, onChange, newer]);
    const jsxComponentDescriptors = useMemo<JsxComponentDescriptor[]>(
      // Filter to JSX flavors before translating — snippets live in the same
      // registry but aren't valid input for @mdxeditor/editor's jsxPlugin, and
      // toJsxComponentDescriptor throws if handed one to surface the misuse.
      () =>
        registeredMdxComponents.filter(isJsxDescriptor).map((descriptor) =>
          siteComponents
            ? toJsxComponentDescriptor({ ...descriptor, Editor: undefined }, FragmentComponentBlock, {
                withImport: false,
              })
            : toJsxComponentDescriptor(descriptor, GenericBlock),
        ),
      [registeredMdxComponents, siteComponents],
    );
    const blockTypeSelect = useMemo(
      () =>
        siteComponents ? (
          <FragmentBlockTypeSelect
            components={registeredMdxComponents.filter(isJsxDescriptor).filter((d) => d.blockType)}
          />
        ) : undefined,
      [registeredMdxComponents, siteComponents],
    );

    // One file decoded at a time: decoding every photo of a pasted article at once can exhaust a phone's memory.
    const preparing = useRef<Promise<unknown>>(Promise.resolve());
    // Wire paste/drop image uploads to the same backend mutation that powers
    // the asset library's UploadModal. The library expects a Promise<string>
    // resolving to the image src; we hand back the link `assetRefOf` stores,
    // so it round-trips identically to a path picked from the asset browser.
    const imageUploadHandler = useCallback(
      async (file: File) => {
        const prepared = preparing.current.then(() => prepareImageUpload(file, DEFAULT_MAX_FILE_SIZE));
        preparing.current = prepared.catch(() => undefined);
        const formData = buildUploadFormData(await prepared, undefined, '/');
        const asset = await uploadAsset.mutateAsync(formData);
        return assetRefOf(asset);
      },
      [uploadAsset],
    );

    return (
      <FragmentModeContext.Provider value={nativeDocument ? 'document' : fragment}>
        <BaseMDXEditor
          key={mounts}
          ref={setEditor}
          diffMarkdown={opened}
          {...props}
          imageDialog={ImagePickerDialog}
          disableImageSettingsButton={true}
          // Insert offers the picture, table, divider line and code block.
          insertButtons={false}
          markdownOnly={nativeDocument}
          imageUploadHandler={imageUploadHandler}
          imagePreviewHandler={imagePreview}
          jsxComponentDescriptors={jsxComponentDescriptors}
          extraPlugins={extraPlugins}
          extraToolbarItems={<InsertMdxComponentButton />}
          blockTypeSelect={blockTypeSelect}
        />
      </FragmentModeContext.Provider>
    );
  },
);

CMSMDXEditor.displayName = 'CMSMDXEditor';
