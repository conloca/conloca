import type { DraftRequest } from '@conloca/mdx';
import type { JsonValue } from '@conloca/mdx/render';
import type { JsxEditorProps } from '@mdxeditor/editor';
import {
  NestedLexicalEditor,
  useLexicalNodeRemove,
  useMdastNodeUpdater,
  useNestedEditorContext,
} from '@mdxeditor/editor';
import { $getNodeByKey, getNearestEditorFromDOMNode } from 'lexical';
import type * as Mdast from 'mdast';
import type { MdxJsxFlowElement } from 'mdast-util-mdx-jsx';
import { type ComponentProps, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { shiftedOffset } from '../../live/markdown-binding.js';
import {
  containsMarkdownMarkers,
  isJsxDescriptor,
  type MdxComponentDescriptor,
  useMdxComponents,
  writeAttribute,
} from '../../mdx-components.js';
import { useSandboxPreviewStyles } from '../../sandbox-preview-styles.js';
import {
  getSelectedBlock,
  isLiveEditing,
  setSelectedBlock,
  trackDraft,
  useSelectedBlock,
} from '../../selected-block.js';
import { getCmsRoute, getUIConfig } from '../../ui-config.js';
import { bodyNeedsStaticHtml, isHtmlTag, mdastToHtml } from '../../utils/mdast-to-html.js';
import {
  effectiveChildren,
  getMdastAtPath,
  getNamedSlotName,
  readAttrs,
  removeMdastNodeAtPath,
  replaceMdastAtPath,
  replaceMdastNodeAtPath,
  slotIdToPath,
  stripBodyFields,
} from '../../utils/mdast-tree.js';
import { sanitizeComponentHtml, sanitizeHtml } from '../../utils/sanitize-html.js';
import { ContentSandbox } from '../sandbox/ContentSandbox.js';

/**
 * One editor component for any MDX JSX block. Replaces the per-component
 * `AsideEditor` / `CardEditor` / ... files in the host project.
 *
 * Markup comes from the integration's `/api/render` endpoint, which runs
 * the real framework component via Astro's Container API and returns the
 * exact HTML the published page would emit. No hardcoded templates, no
 * version-pinned class names — every component the host can render on
 * its live site renders identically in the editor.
 *
 * Editing affordances (prop fields + delete) live in a small overlay row
 * above the block. The body is a `NestedLexicalEditor` portaled into a
 * `<conloca-slot>` element inside the rendered HTML, so wrapper-HTML
 * replacement on prop change preserves the editor's mounting state
 * (focus, selection, undo stack).
 *
 * If a component has no `import` source (descriptor missing), or the
 * render endpoint fails, falls back to a plain wrapper so the body
 * stays editable and the document still saves correctly.
 */

type AnyProps = Record<string, unknown>;

/**
 * One node in the recursive render-tree payload. Leaves emit a single
 * `<conloca-slot data-slot-id="...">` for inline body editing.
 * Containers (with `children`) emit each child's rendered HTML in
 * document order as the parent's default slot, so the final markup
 * matches what Astro would emit for the same MDX — positional CSS
 * (Card colour cycle, CSS-grid placement, etc.) resolves the same
 * way as on the live page.
 *
 * `body` is an HTML-escaped string of the leaf's text content,
 * shipped as fallback so children inside containers (Cards in a
 * CardGrid) display their authored text statically.
 *
 * `bodyHtml` is RAW HTML that REPLACES the conloca-slot wrapper
 * entirely. Used for components whose Astro implementation validates
 * the slot element type (Starlight's `<Steps>` requires `<ol>`,
 * `<FileTree>` requires `<ul>`) — passing `<conloca-slot>` makes the
 * Container API render call throw. With `bodyHtml` set, the server
 * emits the raw HTML directly as the slot content, so the validator
 * sees the expected element. Inline editing isn't possible until
 * we add slot-id markers to specific positions inside the rendered
 * list and portal editors there.
 */
interface RenderTreeNode {
  component: string;
  source: string;
  defaultExport?: boolean;
  props: AnyProps;
  slotId: string;
  body?: string;
  bodyHtml?: string;
  children?: RenderTreeNode[];
  /** Named-slot HTML keyed by slot name. Extracted from
   * `<Fragment slot="...">...</Fragment>` children in the source MDX
   * and passed to the Astro renderer as additional slots. */
  namedSlots?: Record<string, string>;
}

interface RenderRequest {
  tree: RenderTreeNode;
  /**
   * 1-based position of the top-level block among Lexical's root
   * children. Server prepends `documentIndex - 1` hidden phantom
   * siblings inside the wrapper so the real component lands at
   * `:nth-child(N)` for positional CSS rules.
   *
   * Inline (text-kind) components aren't root flow children, so they
   * skip this — set to 0 (or omit) to suppress the wrapping div + phantoms.
   */
  documentIndex: number;
  /**
   * When true, the server emits inline HTML with no `<div
   * class="sl-markdown-content">` wrapper and no phantom siblings,
   * suitable for splicing into a paragraph's text flow. Used for
   * text-kind components like `<Icon>` whose published markup is an
   * inline `<svg>`.
   */
  inline?: boolean;
}

const SLOT_TAG = 'conloca-slot';

/**
 * Find string-prop values inside the SSR'd preview and make their rendering
 * element directly editable. The author types in place; on blur the new
 * value flows back through `onPropChange`, which routes through the same
 * mdast updater the side panel uses — so a LinkCard's `description` can
 * be edited inline OR in the side panel, both update the same source.
 *
 * Resolution is a conservative text-match heuristic: only leaf elements
 * (no element children) whose `textContent.trim()` equals the prop value
 * qualify, AND the match must be unique. If two elements happen to render
 * the same string, or the value is too short to disambiguate (<3 chars),
 * the prop falls back to side-panel-only editing. This avoids accidentally
 * binding the wrong element when a value like "tip" coincides with body
 * text or a CSS class.
 *
 * Off co-editing, commits land on blur (or Enter), not on keystroke: one
 * undo step per field visit. Co-edited, each key is written as it is
 * typed, and `onTyping` holds back the renders that would take the field
 * from under the caret; `current` finds in the block's node the one whose
 * value of the prop a field typed in shows when another wrote it.
 *
 * No registry opt-in for now; the uniqueness + length guards make the
 * heuristic safe enough that "automatically inline-editable for components
 * where it makes sense" matches the zero-config goal of the broader
 * registry work.
 */
function wireInlinePropEditors(
  wrap: HTMLElement,
  attrs: Record<string, unknown>,
  onPropChange: (propName: string, value: string) => void,
  onTyping: (propName: string | null) => void,
  current: (block: MdxJsxFlowElement) => MdxJsxFlowElement | null,
): void {
  for (const [propName, rawValue] of Object.entries(attrs)) {
    if (typeof rawValue !== 'string') continue;
    const value = rawValue.trim();
    if (value.length < 3) continue;
    // Skip markdown-bearing values. A `plaintext-only` contenteditable
    // strips `**bold**` / inline code / link syntax on commit, so we
    // route these props through the side panel instead. The author sees
    // the raw string there and decides whether to keep the formatting.
    // Conservative detection (see `containsMarkdownMarkers`) — false
    // positive cost is "edit via panel" which is fine; false negative
    // cost is silent formatting loss, which isn't.
    if (containsMarkdownMarkers(value)) continue;

    // Two parallel walks, combined for uniqueness. The element walk
    // catches "value lives in a leaf span" cases (LinkCard's
    // `<span class="description">`); the text-node walk catches "value
    // is a text node sibling of an icon" cases (Aside's title sits
    // inside `<p class="starlight-aside__title">` right next to an SVG).
    // Total matches across both walks must equal 1 — otherwise we can't
    // unambiguously bind the prop to a single rendering location and
    // fall back to side-panel-only editing.
    const elementMatches: HTMLElement[] = [];
    for (const el of Array.from(wrap.querySelectorAll<HTMLElement>('*'))) {
      // Leaf-only — skip elements with element children, otherwise we'd
      // turn an entire `<a class="sl-link-card">` into a contenteditable.
      if (el.children.length > 0) continue;
      // Skip already-wired editors so re-renders don't double-bind.
      if (el.hasAttribute('data-conloca-prop')) continue;
      if ((el.textContent ?? '').trim() === value) elementMatches.push(el);
    }
    const textMatches: Text[] = [];
    const walker = wrap.ownerDocument.createTreeWalker(wrap, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
      const t = textNode as Text;
      const parent = t.parentElement;
      // A text node wholly contained by a leaf element is already
      // represented by `elementMatches`; only consider mixed-content
      // parents that have not already been wired.
      if (
        parent &&
        parent.children.length > 0 &&
        !parent.closest('[data-conloca-prop]') &&
        (t.nodeValue ?? '').trim() === value
      ) {
        textMatches.push(t);
      }
      textNode = walker.nextNode();
    }
    if (elementMatches.length + textMatches.length !== 1) continue;

    // Resolve the actual target element. For text-node matches we wrap
    // the value in a fresh span so we have something to attach
    // contenteditable to. Surrounding whitespace stays as plain text
    // nodes either side of the span, so the icon→text spacing the host
    // designed for is preserved.
    let target: HTMLElement;
    if (elementMatches.length === 1) {
      target = elementMatches[0];
    } else {
      const t = textMatches[0];
      const original = t.nodeValue ?? '';
      const idx = original.indexOf(value);
      const before = idx > 0 ? original.slice(0, idx) : '';
      const after = idx + value.length < original.length ? original.slice(idx + value.length) : '';
      const span = wrap.ownerDocument.createElement('span');
      span.textContent = value;
      const parent = t.parentNode!;
      if (before) parent.insertBefore(wrap.ownerDocument.createTextNode(before), t);
      parent.insertBefore(span, t);
      if (after) parent.insertBefore(wrap.ownerDocument.createTextNode(after), t);
      parent.removeChild(t);
      target = span;
    }

    bindInlinePropEditor(target, propName, onPropChange, onTyping, (block) => {
      const node = current(block);
      const held = node ? readAttrs(node)[propName] : undefined;
      return typeof held === 'string' ? held : undefined;
    });
  }
}

/**
 * A field that commits on blur holds typed text only while focused: tracked then, so a save or co-editing can commit it
 * first. `keepField` holds back the renders that would then take the field from under the caret, until it is left.
 * A field that left the page without a blur is released unwritten: its commit holds a stale snapshot of the block.
 */
function trackDraftWhileFocused(
  field: HTMLElement,
  commit: (request: DraftRequest) => boolean,
  keepField: () => void,
): void {
  let release: (() => void) | undefined;
  field.addEventListener('focus', () => {
    release?.();
    release = trackDraft((request) => {
      if (!field.isConnected) {
        release?.();
        return false;
      }
      if (request !== 'check' && commit('check')) keepField();
      return commit(request);
    });
  });
  field.addEventListener('blur', () => release?.());
}

/** Per field typed in place: shows the prop's value in the block's node, if another wrote it (a teammate, an undo). */
const showCurrentValue = new WeakMap<HTMLElement, (block: MdxJsxFlowElement) => void>();

/** Puts `value` in `field` in place of its trimmed text, the caret staying by the text around it. */
function replaceKeepingCaret(field: HTMLElement, value: string): void {
  const before = field.textContent ?? '';
  const selection = field.ownerDocument.getSelection();
  let at = before.length;
  if (selection?.anchorNode && field.contains(selection.anchorNode)) {
    const range = field.ownerDocument.createRange();
    range.selectNodeContents(field);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    at = range.toString().length;
  }
  // What is written is trimmed: spaces typed at either end are not in it yet, so they stay.
  const start = before.length - before.trimStart().length;
  const after = before.slice(0, start) + value + before.slice(Math.max(start, before.trimEnd().length));
  field.textContent = after;
  selection?.collapse(field.firstChild ?? field, shiftedOffset(before, after, at));
}

/**
 * Attach the inline-prop event listeners to a target element. Pulled
 * out of `wireInlinePropEditors` so both the selector-driven path
 * (defaults like Aside's auto-derived "Note" title) and the text-match
 * path (explicit prop values that render as visible text) share the
 * same wiring code — contenteditable attribute, focus override against
 * stretched-link anchors, Enter/Escape semantics, and the commit that
 * flows back through `onPropChange`. `onTyping` names the prop while it
 * is typed in co-editing, `null` once the field is left; `shown` reads
 * the prop's value in the block's node.
 */
function bindInlinePropEditor(
  target: HTMLElement,
  propName: string,
  onPropChange: (propName: string, value: string) => void,
  onTyping: (propName: string | null) => void,
  shown: (block: MdxJsxFlowElement) => string | undefined,
): void {
  // `plaintext-only` keeps the contenteditable from accepting rich
  // formatting (bold, italic, pasted markup). String props are flat
  // text — bolding inside one would silently lose the styling on
  // save anyway, so the affordance shouldn't suggest otherwise.
  target.setAttribute('contenteditable', 'plaintext-only');
  target.setAttribute('data-conloca-prop', propName);
  target.setAttribute('spellcheck', 'true');
  // Small visual cue so the author can tell which inline regions
  // accept editing. Faint outline-color on hover, no layout shift.
  target.classList.add('conloca-inline-prop');

  let committed = (target.textContent ?? '').trim();
  let atFocus = committed;
  const commit = (request: DraftRequest = 'write') => {
    const next = (target.textContent ?? '').trim();
    if (next === committed) return false;
    if (request === 'check') return true;
    committed = next;
    onPropChange(propName, next);
    return true;
  };
  target.addEventListener('focus', () => {
    atFocus = (target.textContent ?? '').trim();
  });
  // An input method's text is not the value until its composition ends: nothing is written or replaced before.
  let composing = false;
  // Co-edited, it writes as it is typed, so teammates see it and no way out of the page drops it; otherwise once the
  // field is left, one undo step per visit.
  const typed = () => {
    if (!isLiveEditing() || composing) return;
    onTyping(propName);
    commit();
  };
  target.addEventListener('input', typed);
  target.addEventListener('compositionstart', () => {
    composing = true;
  });
  target.addEventListener('compositionend', () => {
    composing = false;
    typed();
  });
  target.addEventListener('blur', () => {
    // The window losing focus leaves the field focused, its caret where it was: no render takes the field.
    if (isLiveEditing() && target.ownerDocument.activeElement === target) return;
    commit();
    onTyping(null);
  });
  trackDraftWhileFocused(target, commit, () => onTyping(propName));
  // Each write shows in the block before the next key (a discrete update, rendered at once), so a value other than the
  // last one written is another's.
  showCurrentValue.set(target, (block) => {
    const value = shown(block);
    if (!isLiveEditing() || composing || value === undefined || value === committed) return;
    committed = value;
    replaceKeepingCaret(target, value);
  });
  target.addEventListener('keydown', (e: KeyboardEvent) => {
    // Keys that pick or cancel an input method's text are its own (229: Safari's Enter that ends a composition).
    if (e.isComposing || e.keyCode === 229) return;
    // Enter leaves the field (string props are single-line); Escape puts back the value it had when focused.
    if (e.key === 'Enter') {
      e.preventDefault();
      target.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      target.textContent = atFocus;
      target.blur();
    }
  });
  // Anchor-parent focus override. When the inline-editable element sits
  // inside a clickable anchor (Starlight's `<LinkCard>` wraps title +
  // description in a single `<a>`), the browser's default mousedown
  // focuses the anchor, not our contenteditable child. Override by
  // calling preventDefault() to stop the anchor's default focus, then
  // explicitly focus the contenteditable and place the caret at the
  // click point. `stopPropagation` is intentionally NOT used — the
  // parent block's mousedownCapture still needs to fire so the side
  // panel updates with this block's props.
  target.addEventListener('mousedown', (e: MouseEvent) => {
    e.preventDefault();
    target.focus();
    // `caretPositionFromPoint` is the spec API; WebKit/older Chromium
    // ship `caretRangeFromPoint` instead. Try both, fall back to the
    // end of the text if neither works.
    const doc = target.ownerDocument;
    let range: Range | null = null;
    const cp = (
      doc as unknown as {
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      }
    ).caretPositionFromPoint;
    if (cp) {
      const pos = cp.call(doc, e.clientX, e.clientY);
      if (pos) {
        range = doc.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    } else if (
      (doc as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint
    ) {
      range = (doc as unknown as { caretRangeFromPoint: (x: number, y: number) => Range | null }).caretRangeFromPoint(
        e.clientX,
        e.clientY,
      );
    }
    if (!range) {
      range = doc.createRange();
      range.selectNodeContents(target);
      range.collapse(false);
    }
    const sel = doc.defaultView?.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  });
}

/**
 * Activate the tab the author clicked on inside an SSR'd `<starlight-tabs>`
 * preview. Mirrors what `<starlight-tabs>`'s connectedCallback does at
 * runtime on the published page — toggling `aria-selected` on the trigger
 * and the `hidden` attribute on the matching panel — but runs purely off
 * the DOM we already SSR'd, so the editor doesn't need to load the host's
 * tab script.
 *
 * Starlight's tab markup ([starlight-tabs] > [role=tablist] > a[role=tab]
 * with `href="#tab-panel-N"`, and `<section role="tabpanel" id="...">`
 * siblings of the tablist) is stable enough that this resolves by
 * traversing roles + the href hash. If Starlight ever ships a different
 * variant the resolution falls back to no-op, which is the same as the
 * pre-fix behaviour.
 */
function activateTabInPlace(tab: HTMLElement): void {
  const tablist = tab.closest('[role="tablist"]');
  // The panels live as siblings of the tablist inside the same custom
  // element (or inside a generic ancestor if Starlight changes shape).
  const tabsRoot = tab.closest('starlight-tabs') ?? tablist?.parentElement ?? null;
  if (!tablist || !tabsRoot) return;

  // Deselect every trigger in this tablist; tabindex=-1 keeps keyboard
  // focus order matching Starlight's runtime behaviour.
  for (const t of tablist.querySelectorAll('[role="tab"]')) {
    t.setAttribute('aria-selected', 'false');
    t.setAttribute('tabindex', '-1');
  }
  tab.setAttribute('aria-selected', 'true');
  tab.setAttribute('tabindex', '0');

  // Resolve target panel via the trigger's `href="#id"`. Falls back to
  // positional match if href is missing — covers future Starlight shapes
  // that wire via aria-controls or index.
  const href = tab.getAttribute('href') || '';
  const targetId = href.startsWith('#') ? href.slice(1) : '';
  const panels = Array.from(tabsRoot.querySelectorAll('[role="tabpanel"]'));
  let activeIndex = -1;
  if (targetId) {
    activeIndex = panels.findIndex((p) => p.id === targetId);
  }
  if (activeIndex < 0) {
    const triggers = Array.from(tablist.querySelectorAll('[role="tab"]'));
    activeIndex = triggers.indexOf(tab);
  }
  panels.forEach((p, i) => {
    if (i === activeIndex) p.removeAttribute('hidden');
    else p.setAttribute('hidden', '');
  });
}

/**
 * In-memory cache of rendered HTML keyed by the full tree shape +
 * document index. Same edit state reuses cached HTML without a server
 * roundtrip. Cleared on page reload.
 */
const renderCache = new Map<string, string>();

function cacheKey(req: RenderRequest): string {
  return `${req.documentIndex}::${req.inline ? 'inline::' : ''}${stableStringify(stripBodyFields(req.tree as unknown as AnyProps) as AnyProps)}`;
}

/** `req`'s cache key without the text of item `item` of its list body, which is typed in place. */
function keyApartFrom(req: RenderRequest, item: number | null): string {
  const tree = { ...req.tree };
  if (item !== null && tree.bodyHtml) {
    const body = document.createElement('template');
    body.innerHTML = tree.bodyHtml;
    // Only flat lists are edited in place (see `wireListItemEditors`), so the body's items are its `li`s in order.
    body.content.querySelectorAll('li').item(item)?.replaceChildren();
    tree.bodyHtml = body.innerHTML;
  }
  return cacheKey({ ...req, tree });
}

function stableStringify(obj: AnyProps): string {
  // Stable across key order so attribute reordering doesn't bust the cache.
  // For nested objects/arrays (children trees) JSON.stringify already
  // preserves array order which is what we want.
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const keys = Object.keys(v as object).sort();
      return Object.fromEntries(keys.map((k) => [k, sort((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(sort(obj));
}

async function fetchRendered(req: RenderRequest): Promise<string> {
  const key = cacheKey(req);
  const cached = renderCache.get(key);
  if (cached !== undefined) return cached;

  const res = await fetch(`${getCmsRoute()}/api/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`Render endpoint returned ${res.status}: ${await res.text()}`);
  const html = await res.text();
  renderCache.set(key, html);
  return html;
}

/**
 * Given a child slot element inside a container's SSR'd preview,
 * return the DOM subtree that belongs to ONLY this child. Used to
 * bound the inline-prop scan so we don't accidentally match a
 * sibling child's title.
 *
 * Heuristic: walk up from the slot. Each ancestor is a candidate.
 * We keep walking as long as the parent of the ancestor contains
 * exactly one slot-with-data-slot-id descendant (this slot). The
 * moment we'd step into an ancestor whose subtree contains MORE
 * than one slot — that's the boundary between children — we stop
 * and return the last single-slot ancestor.
 *
 * For Starlight CardGrid the result is the `<article class="card">`
 * for each child. For a future framework that wraps each child
 * differently the same logic applies — we don't care about the
 * specific class names.
 *
 * Returns `null` if the slot isn't actually inside a container with
 * sibling slots (eg edge cases where the framework only emits one
 * child). The caller falls back to wiring against the whole wrapper.
 */
function findChildRegion(slot: HTMLElement): HTMLElement | null {
  let region: HTMLElement = slot;
  let parent = slot.parentElement;
  while (parent) {
    const slotCount = parent.querySelectorAll(`${SLOT_TAG}[data-slot-id]`).length;
    if (slotCount > 1) {
      // Parent encloses more than one child — region is the current
      // node (before stepping into the multi-child container).
      return region === slot ? null : region;
    }
    region = parent;
    parent = parent.parentElement;
  }
  return region === slot ? null : region;
}

/**
 * Find the first mdast `list` node inside a component's effective
 * children. Returns both the list and the path that `getMdastAtPath`
 * would walk to reach it. `null` when no list is present at the top
 * level — eg a regular Aside body where children are paragraphs.
 *
 * Handles two common shapes:
 *   1. `{ name: 'Steps', children: [list] }` — path: `[0]`
 *   2. `{ name: 'Steps', children: [{paragraph, children:[list]}] }`
 *      — `effectiveChildren` unwraps the single-paragraph wrapper, so
 *      the list is still reached at path `[0]`.
 *
 * Restricted to "first child is a list" because that's the strict-
 * slot list pattern (Steps, FileTree). A Card body that happens to
 * contain a list as a non-leading child stays in the regular slot
 * path — those have a real `<conloca-slot>` from the server already.
 */
function findTopLevelList(
  node: MdxJsxFlowElement,
): { list: { children: unknown[]; ordered?: boolean }; path: number[] } | null {
  const effective = effectiveChildren(node as { children?: unknown[] });
  if (effective.length === 0) return null;
  const first = effective[0] as { type?: string; children?: unknown[]; ordered?: boolean } | undefined;
  if (first?.type !== 'list' || !Array.isArray(first.children)) return null;
  return { list: first as { children: unknown[]; ordered?: boolean }, path: [0] };
}

/**
 * Wire each `<li>` of the first ordered/unordered list in the
 * rendered preview as a contenteditable that rewrites the corresponding
 * mdast `listItem`: on blur, or co-edited as it is typed (see
 * `wireInlinePropEditors`; `onTyping` names the item typed in). Used
 * for strict-slot list components (Starlight `<Steps>`, `<FileTree>`) where the
 * framework rejects `<conloca-slot>` children — we can't portal a
 * Lexical editor into them, so we edit the rendered HTML in place.
 *
 * Trade-off vs the portal path: this loses any inline formatting on
 * commit (the blur handler reads `textContent` and rewrites the item
 * as plain text). The rendered output keeps whatever formatting the
 * framework SSR'd (bold survives across renders that don't touch the
 * item), but typing in a step replaces its content with plaintext.
 * For step descriptions and file-tree labels that's usually fine; for
 * heavily-formatted lists the user has to edit through markdown.
 *
 * DOM mutation safety: we DO NOT replace the li's children or inject
 * anything React might reconcile against. Just set `contenteditable`
 * on the existing element and attach listeners. The next render's
 * `wrap.innerHTML = sanitizeComponentHtml(html)` wipes the contenteditable cleanly.
 */
function wireListItemEditors(
  wrap: HTMLElement,
  node: MdxJsxFlowElement,
  updater: (partial: Partial<MdxJsxFlowElement>) => void,
  pendingFocusIndexRef: { current: number | null },
  onTyping: (item: number | null) => void,
): void {
  const found = findTopLevelList(node);
  if (!found) return;
  const domList = wrap.querySelector('ol, ul');
  if (!domList) return;
  const domItems = Array.from(domList.children).filter((c): c is HTMLElement => c.tagName === 'LI');
  if (domItems.length !== found.list.children.length) return;
  // Default-deny tree-shaped lists. A flat plaintext editor over an
  // `<li>` that contains a nested `<ul>`/`<ol>` would collapse the
  // sub-tree into a single text node on commit. FileTree is the
  // canonical case, but the same trap applies to any nav-menu /
  // outline / nested-list component. The side panel still works;
  // authors who need to restructure the tree edit the raw MDX.
  // Future: a proper tree-aware editor can ship as a follow-up that
  // handles recursive wiring, path-scoped writes, and add/remove
  // affordances for sub-items.
  if (domItems.some((li) => li.querySelector('ul, ol') !== null)) return;
  const listOrdered = found.list.ordered ?? false;

  /**
   * Shared helper that writes a new list of items back through the
   * mdast updater, preserving the paragraph-wrap shape if any. All
   * commit / insert / remove paths funnel through this so the
   * write-side logic stays in one place.
   */
  const writeListChildren = (newListChildren: unknown[]) => {
    const newList = { type: 'list', ordered: listOrdered, children: newListChildren };
    const originalKids = (node.children ?? []) as unknown[];
    const isWrapped =
      originalKids.length === 1 && (originalKids[0] as { type?: string } | undefined)?.type === 'paragraph';
    const newChildren = isWrapped ? [{ ...(originalKids[0] as object), children: [newList] }] : [newList];
    updater({ children: newChildren as typeof node.children });
  };
  const buildListItem = (text: string) => ({
    type: 'listItem',
    children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }],
  });

  for (let i = 0; i < domItems.length; i++) {
    const li = domItems[i];
    // Skip already-wired editors so re-renders don't double-bind.
    if (li.hasAttribute('data-conloca-listitem')) continue;
    li.setAttribute('data-conloca-listitem', String(i));
    li.setAttribute('contenteditable', 'plaintext-only');
    li.classList.add('conloca-listitem');
    let committed = (li.textContent ?? '').trim();
    let atFocus = committed;
    const itemIndex = i;
    const commit = (request: DraftRequest = 'write') => {
      const next = (li.textContent ?? '').trim();
      if (next === committed) return false;
      if (request === 'check') return true;
      committed = next;
      // Build a fresh listItem with a single paragraph of plain text.
      // Future enhancement: parse inline markdown so `**bold**` round-
      // trips correctly. For now, plaintext-only matches the editing
      // affordance authors see (no formatting toolbar in the li).
      const newListChildren = found.list.children.map((it, idx) => (idx === itemIndex ? buildListItem(next) : it));
      writeListChildren(newListChildren);
      return true;
    };
    /**
     * Insert an empty list item BELOW this one and ask the next
     * render to focus the new li. The render cycle is:
     *   1. writeListChildren → mdast updates → React re-renders
     *   2. html-injection effect runs `wrap.innerHTML = sanitizeComponentHtml(html)`
     *   3. wireListItemEditors runs again; it sees the pending
     *      focus index and focuses that li.
     * The ref decouples the focus request from the render — we
     * can't focus the new li synchronously because it doesn't
     * exist in the DOM yet.
     */
    const insertItemBelow = () => {
      // Commit current text first so we don't lose any unsaved
      // typing in this li. `commit` is a no-op if nothing changed.
      const currentText = (li.textContent ?? '').trim();
      const updatedCurrent = buildListItem(currentText);
      const newListChildren = [
        ...found.list.children.slice(0, itemIndex),
        updatedCurrent,
        buildListItem(''),
        ...found.list.children.slice(itemIndex + 1),
      ];
      pendingFocusIndexRef.current = itemIndex + 1;
      writeListChildren(newListChildren);
    };
    /**
     * Remove this list item from the list. Used when the author
     * presses Backspace at the start of an already-empty step. If
     * removing would leave the list empty we leave one empty item
     * — Starlight's `<Steps>` rejects an empty `<ol>` and the
     * author probably wants to keep editing.
     */
    const removeSelf = () => {
      if (found.list.children.length <= 1) return;
      const newListChildren = found.list.children.filter((_, idx) => idx !== itemIndex);
      // Focus the previous item after re-render (or the new first
      // item if we removed the head).
      pendingFocusIndexRef.current = Math.max(0, itemIndex - 1);
      writeListChildren(newListChildren);
    };

    li.addEventListener('focus', () => {
      atFocus = (li.textContent ?? '').trim();
    });
    // An input method's text is not the item's until its composition ends: nothing is written before.
    let composing = false;
    // Co-edited, it writes as it is typed, as a prop typed in place does.
    const typed = () => {
      if (!isLiveEditing() || composing) return;
      onTyping(itemIndex);
      commit();
    };
    li.addEventListener('input', typed);
    li.addEventListener('compositionstart', () => {
      composing = true;
    });
    li.addEventListener('compositionend', () => {
      composing = false;
      typed();
    });
    li.addEventListener('blur', () => {
      commit();
      onTyping(null);
    });
    trackDraftWhileFocused(li, commit, () => onTyping(itemIndex));
    li.addEventListener('keydown', (e) => {
      // Keys that pick or cancel an input method's text are its own (229: Safari's Enter that ends a composition).
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        // Enter splits the list: commit current text, append a new
        // empty item below, focus it. Standard list-editor pattern
        // (Notion, Bear, native markdown editors).
        e.preventDefault();
        insertItemBelow();
      } else if (e.key === 'Backspace') {
        // Backspace at the start of an empty item removes the item.
        // Anywhere else: default delete-character behaviour.
        const text = (li.textContent ?? '').trim();
        if (text.length === 0) {
          e.preventDefault();
          removeSelf();
        }
      } else if (e.key === 'Escape') {
        // Puts back the text the item had when focused.
        e.preventDefault();
        li.textContent = atFocus;
        li.blur();
      }
    });
  }

  // After every re-wire pass, honor any pending focus request from
  // the previous render's keyboard handler. This is what makes Enter
  // / Backspace feel responsive — the new li appears AND gets the
  // caret in one perceived action.
  if (pendingFocusIndexRef.current !== null) {
    const targetIdx = pendingFocusIndexRef.current;
    pendingFocusIndexRef.current = null;
    const target = domItems[targetIdx];
    if (target) {
      // Defer to next microtask so any in-flight focus management
      // (Lexical refocus after the discrete update) settles first.
      Promise.resolve().then(() => {
        target.focus();
        // Place caret at start for the freshly-inserted empty item.
        const range = target.ownerDocument.createRange();
        range.selectNodeContents(target);
        range.collapse(true);
        const sel = target.ownerDocument.defaultView?.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      });
    }
  }
}

/**
 * Walk the mdast subtree starting at `node` and build the render-tree
 * payload. Children that are JSX elements (flow OR text — MDX parses
 * inline-written JSX as text variants) with a registered descriptor
 * are recursed into; anything else terminates the recursion and the
 * parent ends up with a single body slot like a leaf would.
 *
 * `isRoot=true` means this is the top-level node the caller will
 * portal a Lexical editor into. We skip the static text fallback on
 * the root so the portal isn't stacked on top of duplicate text —
 * the editor itself owns the body content for the root. Nested
 * leaves (children inside a container) DO get the fallback, since
 * they aren't being portaled into yet (Phase 3).
 */
function buildRenderTree(
  node: MdxJsxFlowElement,
  descriptors: ReadonlyArray<MdxComponentDescriptor>,
  slotIdPrefix: string,
  isRoot = false,
): RenderTreeNode | null {
  const name = node.name ?? '';
  const desc = descriptors.find((d): d is MdxComponentDescriptor => 'name' in d && d.name === name);
  const jsxDesc = desc && isJsxDescriptor(desc) ? desc : null;
  const source = jsxDesc?.import?.from;
  if (!source) return null;

  const allKids = effectiveChildren(node as { children?: unknown[] });

  // Extract `<Fragment slot="name">…</Fragment>` children into a
  // namedSlots map and continue body processing with the remaining
  // (default-slot) children only. This is the Astro convention for
  // multi-slot components like `<Layout>` or `<Hero>`.
  const namedSlots: Record<string, string> = {};
  const kids: unknown[] = [];
  for (const child of allKids) {
    const slot = getNamedSlotName(child);
    if (slot) {
      const inner = (child as { children?: unknown[] }).children;
      namedSlots[slot] = sanitizeHtml(mdastToHtml({ children: Array.isArray(inner) ? inner : [] }));
    } else {
      kids.push(child);
    }
  }

  const children: RenderTreeNode[] = [];
  let hasJsxChildren = false;
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i] as { type?: string };
    if (child?.type === 'mdxJsxFlowElement' || child?.type === 'mdxJsxTextElement') {
      const childTree = buildRenderTree(child as MdxJsxFlowElement, descriptors, `${slotIdPrefix}.${i}`);
      if (childTree) {
        children.push(childTree);
        hasJsxChildren = true;
      }
    }
  }

  // If the body is a markdown list (Steps/FileTree), render it as
  // raw HTML — those components' Astro implementations validate the
  // slot tag name and reject `<conloca-slot>`. `bodyHtml` makes the
  // server emit our rendered list directly as the slot content with
  // no wrapper.
  const bodyHtml =
    !hasJsxChildren && bodyNeedsStaticHtml(kids) ? sanitizeHtml(mdastToHtml({ children: kids })) : undefined;

  // Previously, nested leaves shipped a static-text `body` fallback
  // inside their slot so authored text was visible even without an
  // inline editor — back when only the root slot got a Lexical
  // portal. Every container child now gets its own `ContainerSlotEditor`
  // portaled in (see `GenericBlock`), so the slot's owner is always
  // an editor. Emitting `body` here would render the same text twice:
  // once as static text from the SSR'd slot, once via the portaled
  // editor's contentEditable. Always omit.
  const body: string | undefined = undefined;

  return {
    component: name,
    source,
    defaultExport: jsxDesc?.import?.default ?? false,
    props: readAttrs(node),
    slotId: slotIdPrefix,
    ...(hasJsxChildren ? { children } : {}),
    ...(body ? { body } : {}),
    ...(bodyHtml ? { bodyHtml } : {}),
    ...(Object.keys(namedSlots).length > 0 ? { namedSlots } : {}),
  };
}

/**
 * True when every non-trivial child of `node` is itself a JSX element
 * (flow or text variant). This is the "container" case (CardGrid with
 * Cards inside, Tabs with TabItems). Text-bearing or mixed children
 * fall through to leaf rendering with one body slot.
 */
function isPureContainer(node: MdxJsxFlowElement): boolean {
  const allKids = effectiveChildren(node as { children?: unknown[] });
  if (allKids.length === 0) return false;
  // Ignore named-slot Fragments — they're passed as separate slots,
  // not part of the default-body container detection.
  const kids = allKids.filter((k) => getNamedSlotName(k) == null);
  if (kids.length === 0) return false;
  let sawJsx = false;
  for (const child of kids) {
    const c = child as { type?: string; value?: unknown };
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'mdxJsxFlowElement' || c.type === 'mdxJsxTextElement') {
      sawJsx = true;
      continue;
    }
    // Permit pure-whitespace text nodes between block JSX.
    if (c.type === 'text' && typeof c.value === 'string' && c.value.trim() === '') continue;
    return false;
  }
  return sawJsx;
}

type BodyProps = ComponentProps<typeof NestedLexicalEditor>['contentEditableProps'] & Record<`data-${string}`, string>;

/** Marks a body that holds paragraphs, lists and tables, not one line of text. */
const BLOCK_BODY: BodyProps = { 'data-conloca-block-body': '' };
/** Marks the body of a child that holds one line of text, inside a container that holds blocks. */
const ONE_LINE_BODY: BodyProps = { 'data-conloca-one-line-body': '' };

/**
 * One nested editor scoped to a single child inside a container's
 * render-tree. The parent's MDXEditor `JsxNode` owns the WHOLE mdast
 * subtree (CardGrid + its Cards + grandchildren) as one opaque blob;
 * we can't give each child its own Lexical node within the library's
 * data model. Instead, this component sits inside the parent's JsxEditor
 * context (via `<NestedLexicalEditor>`) and uses `getContent` /
 * `getUpdatedMdastNode` to read and write a SPECIFIC child by mdast
 * path. The same `effectiveChildren` unwrap that buildRenderTree did
 * on read is mirrored in the write helper so the original tree shape
 * round-trips on save.
 *
 * Concurrency caveat: when two `ContainerSlotEditor` instances inside
 * the same parent both fire `getUpdatedMdastNode`, each sees the
 * parent snapshot captured by `useMdastNodeUpdater` at its render
 * time. MDXEditor's `discrete: true` update path makes the parent
 * commit synchronously between blurs and React re-renders before
 * the next blur could fire, so blur-driven prose edits are safe. The
 * race exists only for non-blur updates (codemirror's
 * `NESTED_EDITOR_UPDATED_COMMAND` while still focused) — vanishingly
 * rare in container-child editing today.
 */
function ContainerSlotEditor({ path }: { path: number[] }) {
  const { mdastNode } = useNestedEditorContext<MdxJsxFlowElement>();
  // As mounted: an edit of the container can leave another child at this path until the next render.
  const [block] = useState(() => getMdastAtPath(mdastNode, path)?.type === 'mdxJsxFlowElement');
  return (
    <NestedLexicalEditor<MdxJsxFlowElement>
      block={block}
      contentEditableProps={block ? BLOCK_BODY : ONE_LINE_BODY}
      getContent={(parent) => {
        const target = getMdastAtPath(parent, path);
        return (target?.children as Mdast.PhrasingContent[]) ?? [];
      }}
      getUpdatedMdastNode={(parent, newChildren) =>
        replaceMdastAtPath(parent, path, newChildren as MdxJsxFlowElement['children'])
      }
    />
  );
}

export function GenericBlock({ mdastNode }: JsxEditorProps) {
  const updater = useMdastNodeUpdater<MdxJsxFlowElement>();
  const removeNode = useLexicalNodeRemove();
  const descriptors = useMdxComponents();
  const descriptorsByName = useMemo(() => {
    const byName = new Map<string, MdxComponentDescriptor>();
    for (const candidate of descriptors) {
      if ('name' in candidate) byName.set(candidate.name, candidate);
    }
    return byName;
  }, [descriptors]);
  const { parentEditor, lexicalNode } = useNestedEditorContext();

  const node = mdastNode as MdxJsxFlowElement;
  const attrs = readAttrs(node);
  const name = node.name ?? '';
  const found = descriptorsByName.get(name);
  const descriptor = found && isJsxDescriptor(found) ? found : null;
  const source = descriptor?.import?.from;

  // Inline (text-kind) components — `<Icon>`, anything rendered as
  // `mdxJsxTextElement` — sit inside a paragraph's text flow and must
  // NOT carry block wrappers. The phantom-sibling / `sl-markdown-content`
  // path only makes sense for root-level flow blocks (Card colour
  // cycle, CSS-grid placement); for inline elements it would force a
  // line break and stack hidden siblings around the glyph.
  const isInline = descriptor?.kind === 'text';

  // This block's 1-based position among Lexical's root-level children.
  // Passed to the render endpoint so it can prepend phantom siblings and
  // restore the same `:nth-child(N)` position the live page would have.
  // Subscribes to the parent editor so the index updates when the user
  // adds, deletes, or reorders blocks above this one. Inline components
  // skip this entirely — they aren't root children.
  const [documentIndex, setDocumentIndex] = useState(1);
  useEffect(() => {
    if (isInline) return;
    const computeIndex = () => {
      parentEditor.getEditorState().read(() => {
        const me = $getNodeByKey(lexicalNode.getKey());
        // Walk up to the root-level child (a JSX block lives inside a
        // Lexical paragraph; the paragraph is the root's direct child).
        let cursor = me;
        while (cursor && cursor.getParent() && cursor.getParent()?.getParent() !== null) {
          cursor = cursor.getParent();
        }
        const root = cursor?.getParent();
        if (root && cursor) {
          const idx = root.getChildren().indexOf(cursor);
          if (idx >= 0) setDocumentIndex(idx + 1);
        }
      });
    };
    computeIndex();
    return parentEditor.registerUpdateListener(computeIndex);
  }, [parentEditor, lexicalNode, isInline]);

  // Container mode: when all of this node's children are themselves
  // JSX flow elements with known descriptors, we render the whole
  // subtree in one server call so the children emerge as real DOM
  // siblings of their parent (vs. each child rendering in its own
  // wrapper). This fixes CSS grid layout and positional CSS for
  // components like CardGrid and Tabs whose children must be direct
  // DOM children of the container.
  const containerMode = isPureContainer(node);

  // Build the full render-tree payload. For leaves this is one node
  // with a `<conloca-slot>` body slot. For containers it recurses
  // into children. `tree` is null when we lack an import source for
  // the root component — the fallback wrapper handles that path.
  const renderEndpoint = getUIConfig().renderEndpoint !== false;
  const tree = useMemo<RenderTreeNode | null>(
    () => (renderEndpoint ? buildRenderTree(node, descriptors, 'root', true) : null),
    // mdast attrs/children are regenerated on every render but
    // structurally stable, so we use stableStringify in cacheKey to
    // dedupe identical requests. Recomputing the tree per render is
    // cheap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [node, descriptors, renderEndpoint],
  );

  const selectionSignature = useMemo(() => stableStringify({ node }), [node]);
  const renderReq = useMemo<RenderRequest | null>(
    () => (tree ? { tree, documentIndex, ...(isInline ? { inline: true } : {}) } : null),
    [tree, documentIndex, isInline],
  );

  const [html, setHtml] = useState<string | null>(() =>
    renderReq ? (renderCache.get(cacheKey(renderReq)) ?? null) : null,
  );
  const [error, setError] = useState<string | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [slotEl, setSlotEl] = useState<Element | null>(null);
  /** Container-mode slots: slot-id → element. Each entry portals a
   * `<ContainerSlotEditor>` into that element so every child's body
   * is inline-editable, even when N children share one SSR'd wrapper. */
  const [containerSlots, setContainerSlots] = useState<Map<string, Element>>(() => new Map());
  /** Index of a list item that should receive focus after the next
   * render commits. Set by the Enter / Backspace handlers in
   * `wireListItemEditors`; consumed by the same function on the
   * next re-wire pass. Lives at component level (not effect-local)
   * so it survives across render cycles. */
  const pendingListItemFocusRef = useRef<number | null>(null);
  // Preview wiring must only re-run when the rendered HTML changes:
  // replacing innerHTML during selection-only renders would destroy
  // contenteditable focus. Keep the current editor bindings in a ref so
  // that the HTML-triggered effect still commits through the latest node.
  const previewBindingsRef = useRef({ attrs, node, updater });
  previewBindingsRef.current.attrs = attrs;
  previewBindingsRef.current.node = node;
  previewBindingsRef.current.updater = updater;

  /** What is typed in place in this block's preview while co-edited (a prop, a list item), until its field is left. */
  const [typingProp, setTypingProp] = useState<string | null>(null);
  const [typingItem, setTypingItem] = useState<number | null>(null);
  const requested = useRef<RenderRequest | null>(null);

  // A prop typed in place shows the value the block now holds when another wrote it (a teammate, an undo).
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && wrapperRef.current?.contains(focused)) showCurrentValue.get(focused)?.(node);
  }, [node]);

  // Fetch (or serve from cache) the rendered HTML on prop changes.
  useEffect(() => {
    if (!renderReq) return;
    // The author's typing in a field of the preview needs no render while they type: the field shows it, and a render
    // would take the field from under the caret. A prop typed in place holds back every render of its block, which
    // shows what changed meanwhile once the field is left; a list item holds back only the renders of its own text.
    if (
      requested.current &&
      (typingProp !== null ||
        (typingItem !== null && keyApartFrom(renderReq, typingItem) === keyApartFrom(requested.current, typingItem)))
    )
      return;
    requested.current = renderReq;
    let cancelled = false;
    setError(null);
    fetchRendered(renderReq)
      .then((next) => {
        if (!cancelled) setHtml(next);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        console.warn('[Conloca] GenericBlock render failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [renderReq, typingProp, typingItem]);

  // Imperatively swap the wrapper's inner HTML when the rendered
  // string changes, then locate every body slot in the SSR'd markup.
  //
  // Leaf mode: one `<conloca-slot>` at the root, portaled with a
  // single `<NestedLexicalEditor>` for the component's body.
  //
  // Container mode: each child JSX node also emits a slot (carrying
  // its `data-slot-id` from the buildRenderTree path). Each gets its
  // own portaled `<ContainerSlotEditor>` scoped to that child's mdast
  // subtree via path resolution — so editing the body of a Card
  // inside a CardGrid works the same as editing the body of a
  // root-level Aside.
  useEffect(() => {
    const wrap = wrapperRef.current;
    if (!wrap || html == null) return;
    const { attrs: currentAttrs, node: currentNode, updater: currentUpdater } = previewBindingsRef.current;
    // Written to the node the block holds at the time: a prop typed in place writes on every key while co-edited, with
    // no render, so no rewiring, in between.
    const currentOnPropChange = (propName: string, value: JsonValue | null | undefined) => {
      const { node: latest, updater: write } = previewBindingsRef.current;
      write({ attributes: writeAttribute<MdxJsxFlowElement>(latest.attributes, propName, value) });
    };
    // The render-endpoint RESPONSE lands in the PRIVILEGED admin document here
    // (this fourth content-execution site can't be iframed — the portaled
    // Lexical editors need same-origin DOM access). It is DOMPurified before the
    // innerHTML assignment so no active markup reaches the privileged document,
    // whatever produced it: the `bodyHtml`/`namedSlots` we send, OR a string prop
    // a registered component reflected through `set:html`. `sanitizeComponentHtml`
    // is used (not the strict author `sanitizeHtml`) because the response is our
    // OWN registered-component output — it keeps the `<iframe>` embeds and SVG
    // `<use>` icons real components emit, while still stripping scripts, `on*`
    // handlers, dangerous URL schemes, and CSS `url()` beacons. Escaped entities
    // survive untouched, so legitimate prop text (`5 &lt; 10`) still renders;
    // `conloca-slot` stays allowlisted so the inline-editing slots survive.
    // A new render (a teammate's insert above shifts every block's index, which re-renders it) must not take the
    // author's place. A field that commits on blur (an inline prop or a list item) is committed first, and an inline
    // prop is refocused below with its text; the body slots move into the new markup as they are, so their editors
    // stay mounted, and focus goes back into them.
    const focused =
      document.activeElement instanceof HTMLElement && wrap.contains(document.activeElement)
        ? document.activeElement
        : null;
    const typedProp = focused?.getAttribute('data-conloca-prop');
    const typed = focused?.textContent ?? '';
    if (focused?.matches('[data-conloca-prop], [data-conloca-listitem]')) focused.blur();
    const slots = new Map(Array.from(wrap.querySelectorAll(SLOT_TAG), (el) => [el.getAttribute('data-slot-id'), el]));
    wrap.innerHTML = sanitizeComponentHtml(html);
    for (const el of Array.from(wrap.querySelectorAll(SLOT_TAG))) {
      const kept = slots.get(el.getAttribute('data-slot-id'));
      if (kept) el.replaceWith(kept);
    }
    // After replacing the preview HTML, scan for string-prop values that
    // appear exactly once as a leaf element's textContent and wire those
    // elements as contenteditable. Authors edit eg LinkCard's `description`
    // in place; the blur handler commits via `onPropChange`. Runs after
    // every prop change because the new HTML wipes prior contenteditable
    // attributes — re-wiring keeps inline editing alive across re-renders.
    wireInlinePropEditors(wrap, currentAttrs, currentOnPropChange, setTypingProp, (block) => block);
    if (containerMode) {
      // Multiple slots — discover them all and key by slot-id so the
      // path resolution in `ContainerSlotEditor` can find the right
      // mdast subtree to edit.
      const next = new Map<string, Element>();
      const slotEls = wrap.querySelectorAll(`${SLOT_TAG}[data-slot-id]`);
      for (const el of Array.from(slotEls)) {
        const slotId = el.getAttribute('data-slot-id');
        if (slotId) next.set(slotId, el);
      }
      setContainerSlots(next);
      setSlotEl(null);
      // Per-child inline-prop wiring. The container's own
      // `wireInlinePropEditors` call above only matches against the
      // container's props (eg CardGrid's `stagger`) — child Cards'
      // `title` and `icon` values are skipped because the matcher
      // doesn't know they belong to a child. For each child slot
      // we find the enclosing region (the DOM subtree the framework
      // rendered for that one child), then run the matcher against
      // the child's own attrs with a child-scoped `onPropChange` that
      // routes through `replaceMdastNodeAtPath`. This is what lets
      // the author click "First card" inside a CardGrid and edit it.
      for (const [slotId, slotEl] of next) {
        const childPath = slotIdToPath(slotId);
        const childNode = getMdastAtPath(currentNode, childPath);
        if (!childNode) continue;
        const region = findChildRegion(slotEl as HTMLElement);
        if (!region) continue;
        // Tag the child's enclosing region with its path so the
        // wrapper-level mousedown/focus handler (`handleSelect`) can
        // resolve which child a click landed in. The slot-id walk
        // alone isn't enough — clicks on a child's title or icon
        // (which sit OUTSIDE the slot) wouldn't find a slot ancestor
        // via `closest`. This attribute IS a child ancestor in those
        // cases, so `closest('[data-conloca-child-path]')` lands on
        // the right region.
        region.setAttribute('data-conloca-child-path', slotId);
        const childAttrs = readAttrs(childNode);
        const childOnPropChange = (propName: string, value: JsonValue | null | undefined) => {
          const { node: latest, updater: write } = previewBindingsRef.current;
          const child = getMdastAtPath(latest, childPath);
          // A path gone stale (off co-editing, a structural edit before the next render) can name another node.
          if (!child || child.type !== childNode.type || child.name !== childNode.name) return;
          const newChild = {
            ...child,
            attributes: writeAttribute<MdxJsxFlowElement>(child.attributes, propName, value),
          };
          write({ children: replaceMdastNodeAtPath(latest, childPath, newChild).children });
        };
        wireInlinePropEditors(region, childAttrs, childOnPropChange, setTypingProp, (block) =>
          getMdastAtPath(block, childPath),
        );
      }
    } else {
      // Not a JSX container (so `containerMode` is false). But the
      // mdast might still be a list-based strict-slot component (Steps,
      // FileTree, anything else whose framework component validates
      // its slot as a real `<ol>` / `<ul>` and rejects `<conloca-slot>`
      // children). For those, we wire each `<li>` as a contenteditable
      // that commits on blur (as typed when co-edited) — no DOM mutation, no portal collision
      // with React. Trade-off: plaintext-only commits (loses bold/
      // italic on edit). Future enhancement: parse inline markdown
      // back from contenteditable text so formatting round-trips.
      wireListItemEditors(wrap, currentNode, currentUpdater, pendingListItemFocusRef, setTypingItem);
      setContainerSlots(new Map());
      setSlotEl(wrap.querySelector(SLOT_TAG));
    }
    const field = typedProp
      ? Array.from(wrap.querySelectorAll<HTMLElement>('[data-conloca-prop]')).find(
          (el) => el.getAttribute('data-conloca-prop') === typedProp,
        )
      : undefined;
    if (field) {
      field.textContent = typed;
      field.focus();
      document.getSelection()?.selectAllChildren(field);
      document.getSelection()?.collapseToEnd();
    } else if (focused?.isConnected && document.activeElement !== focused) {
      // A body's editor keeps its caret; focusing it through Lexical puts the caret back on the page.
      const body = getNearestEditorFromDOMNode(focused);
      if (body) body.focus();
      else focused.focus();
    }
    // `previewBindingsRef` supplies the current attrs, node, and updater
    // without making their render-local identities effect triggers.
    // This preserves focus while preventing stale editor callbacks.
  }, [html, containerMode]);

  // `<Aside>text</Aside>` on one line is an inline element, whatever its descriptor says: it holds a line of text.
  const block = node.type === 'mdxJsxFlowElement';
  const slot = (
    <NestedLexicalEditor<MdxJsxFlowElement>
      block={block}
      contentEditableProps={block ? BLOCK_BODY : undefined}
      getContent={(n) => n.children as Mdast.PhrasingContent[]}
      getUpdatedMdastNode={(n, children) => ({ ...n, children: children as MdxJsxFlowElement['children'] })}
    />
  );

  const onPropChange = useCallback(
    (propName: string, next: JsonValue | null | undefined) => {
      // Route through the type-aware writer so booleans become JSX
      // shorthand (`<CardGrid stagger />`), numbers become expressions
      // (`<Box columns={3} />`), and strings stay as string literals.
      // The inline-prop editor in the preview still calls this with
      // string values — `writeAttribute` handles those identically to
      // `writeStringAttribute` (the previous narrow writer).
      updater({ attributes: writeAttribute(node.attributes, propName, next) as typeof node.attributes });
    },
    [updater, node.attributes],
  );

  // Publish to the side-panel registry whenever this block is the
  // currently-selected one, or its props change while still selected.
  // The panel reads `descriptor`/`attrs` to render the form and calls
  // back through `onPropChange`/`removeNode` (closed over the block's
  // own updater hooks) so updates flow on the same path inline editing
  // used.
  // Stable per-block identity. `useLexicalNodeRemove` returns a fresh
  // closure on each render so we can't key off `removeNode`. The Lexical
  // node `getKey()` is stable for the block's whole lifetime and unique
  // across siblings — exactly what the side-panel registry and the
  // `is-selected` className need to identify the active block.
  const blockKey = lexicalNode.getKey();
  // Selection publication is keyed by a structural signature rather
  // than render-local mdast and callback identities. The mutable
  // bindings keep the published handlers current without feeding the
  // external selection store an infinite render loop.
  const selectionBindingsRef = useRef({
    signature: selectionSignature,
    attrs,
    onPropChange,
    removeNode,
    node,
    updater,
  });
  const selectionBindings = selectionBindingsRef.current;
  selectionBindings.signature = selectionSignature;
  selectionBindings.attrs = attrs;
  selectionBindings.onPropChange = onPropChange;
  selectionBindings.removeNode = removeNode;
  selectionBindings.node = node;
  selectionBindings.updater = updater;

  useEffect(() => {
    const bindings = selectionBindingsRef.current;
    // Effects run after commit; only publish a snapshot that matches the
    // structural change which scheduled this effect.
    if (bindings.signature !== selectionSignature) return;
    const {
      attrs: currentAttrs,
      onPropChange: currentOnPropChange,
      removeNode: currentRemoveNode,
      node: currentNode,
      updater: currentUpdater,
    } = bindings;
    if (!descriptor) return;
    const current = getSelectedBlock();
    if (!current) return;
    if (current.key === blockKey) {
      // Container/leaf itself is selected — republish with current attrs.
      setSelectedBlock({
        key: blockKey,
        name,
        descriptor,
        attrs: currentAttrs,
        onPropChange: currentOnPropChange,
        onRemove: currentRemoveNode,
      });
      return;
    }
    // A child of this container might be the selection. Child keys are
    // `${containerKey}:${dotPath}` — strip our prefix to find which
    // child path the panel is showing. Re-resolve that child from the
    // current mdast so panel inputs reflect prop edits done elsewhere
    // (inline editor commits, programmatic updates).
    if (containerMode && current.key.startsWith(`${blockKey}:`)) {
      const dotPath = current.key.slice(blockKey.length + 1);
      const childPath = dotPath ? dotPath.split('.').map((s) => Number.parseInt(s, 10)) : [];
      const childNode = getMdastAtPath(currentNode, childPath);
      if (!childNode || childNode.name !== current.name) return;
      const childDescriptor = descriptorsByName.get(childNode.name);
      if (!childDescriptor || !isJsxDescriptor(childDescriptor)) return;
      const childAttrs = readAttrs(childNode);
      const childOnPropChange = (propName: string, value: JsonValue | null | undefined) => {
        const newChild = {
          ...childNode,
          attributes: writeAttribute(childNode.attributes, propName, value),
        } as MdxJsxFlowElement;
        const next = replaceMdastNodeAtPath(currentNode, childPath, newChild);
        currentUpdater({ children: next.children as typeof currentNode.children });
      };
      const childOnRemove = () => {
        const next = removeMdastNodeAtPath(currentNode, childPath);
        currentUpdater({ children: next.children as typeof currentNode.children });
      };
      setSelectedBlock({
        key: current.key,
        name: childNode.name,
        descriptor: childDescriptor,
        attrs: childAttrs,
        onPropChange: childOnPropChange,
        onRemove: childOnRemove,
      });
    }
    // The signature changes only when mdast content changes; the
    // descriptor map changes only when the host registry changes.
    // Render-local editor bindings are read from the ref above.
  }, [selectionSignature, descriptor, name, blockKey, containerMode, descriptorsByName]);

  // A block that goes (a teammate's change rebuilt the block around it, or it was removed) leaves the side panel
  // bound to nothing, where a prop change would silently go nowhere. Checked after the commit: StrictMode's rehearsal
  // unmount leaves the block in place, and a rebuilt top-level block has already handed its selection on.
  useEffect(
    () => () => {
      queueMicrotask(() => {
        const gone =
          parentEditor.getRootElement() === null ||
          !parentEditor.getEditorState().read(() => $getNodeByKey(blockKey) !== null);
        if (gone && getSelectedBlock()?.key.split(':')[0] === blockKey) setSelectedBlock(null);
      });
    },
    [parentEditor, blockKey],
  );

  const handleSelect = useCallback(
    (e?: React.SyntheticEvent) => {
      if (!descriptor) return;
      // Container resolution: when the click/focus landed inside a
      // child slot (eg a Card inside a CardGrid), publish the CHILD's
      // descriptor + attrs to the panel instead of the container's.
      // The same wrapper handler covers both cases — we walk from the
      // event target to find the nearest `data-slot-id` ancestor; if
      // one exists, the user clicked into a child, otherwise the click
      // hit container-level chrome and the container itself is the
      // selection.
      if (containerMode && e) {
        const target = e.target as HTMLElement | null;
        // Prefer the child-region marker stamped by the html-injection
        // effect — covers clicks anywhere inside a child (title, icon,
        // body). The slot-id fallback covers the case where the
        // region marker is missing (eg edge cases where the region
        // walker couldn't find a bounded subtree).
        const regionEl = target?.closest<HTMLElement>('[data-conloca-child-path]');
        const slotEl = regionEl ?? target?.closest<HTMLElement>('[data-slot-id]');
        if (slotEl) {
          const slotId = slotEl.getAttribute('data-conloca-child-path') ?? slotEl.getAttribute('data-slot-id') ?? '';
          const childPath = slotIdToPath(slotId);
          const childNode = getMdastAtPath(node, childPath);
          if (childNode?.name) {
            const childDescriptor = descriptors.find((d) => d.name === childNode.name);
            if (childDescriptor && isJsxDescriptor(childDescriptor)) {
              const childAttrs = readAttrs(childNode);
              const childKey = `${blockKey}:${childPath.join('.')}`;
              const childOnPropChange = (propName: string, value: JsonValue | null | undefined) => {
                const newChild = {
                  ...childNode,
                  attributes: writeAttribute(childNode.attributes, propName, value),
                } as MdxJsxFlowElement;
                const next = replaceMdastNodeAtPath(node, childPath, newChild);
                updater({ children: next.children as typeof node.children });
              };
              const childOnRemove = () => {
                const next = removeMdastNodeAtPath(node, childPath);
                updater({ children: next.children as typeof node.children });
              };
              setSelectedBlock({
                key: childKey,
                name: childNode.name,
                descriptor: childDescriptor,
                attrs: childAttrs,
                onPropChange: childOnPropChange,
                onRemove: childOnRemove,
              });
              return;
            }
          }
        }
      }
      setSelectedBlock({ key: blockKey, name, descriptor, attrs, onPropChange, onRemove: removeNode });
    },
    [blockKey, descriptor, name, attrs, onPropChange, removeNode, containerMode, node, descriptors, updater],
  );

  // SSR'd component previews ship with real interactive anchors — Starlight
  // `<LinkCard>`s navigate, `<Tabs>` triggers are `<a role="tab" href="#...">`,
  // any `<a>` inside a `<Card>` body, etc. In a live page Starlight's custom
  // elements (`<starlight-tabs>`) wire click → tab-panel toggle, and link
  // anchors navigate. In the editor neither of those is desirable: the JS
  // that runs `<starlight-tabs>`'s connectedCallback isn't loaded under
  // /__cms, and navigation yanks the author away from what they're editing.
  //
  // So intercept anchor clicks in capture phase and handle the two cases:
  //   1. `[role="tab"]` → switch tabs in place (manual ARIA toggle that
  //      mirrors what `<starlight-tabs>` would do at runtime). The author
  //      can now click "npm" to see and edit the npm tab body.
  //   2. Any other `<a>` → swallow. Selection still fires from the
  //      `mousedown` handler so the block becomes selected as if it were a
  //      static surface.
  //
  // `auxclick` (middle-click) gets the anchor swallow too — without it
  // middle-click on a LinkCard would still "open in new tab" and escape
  // the editor.
  const handleAnchorClickInPreview = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const tab = target?.closest('[role="tab"]');
    if (tab) {
      e.preventDefault();
      e.stopPropagation();
      activateTabInPlace(tab as HTMLElement);
      return;
    }
    if (target?.closest('a')) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  // Per-block "am I selected" subscription. Compares the registry's
  // current key with this block's stable key; safe across re-renders.
  // The CSS hook is the `is-selected` class on the wrapper, which paints
  // the accent outline; the side panel keys off the same registry.
  const selected = useSelectedBlock();
  const isSelected = selected?.key === blockKey;
  const sandboxStyles = useSandboxPreviewStyles();

  // Raw HTML in MDX (`<div class="x">`, `<details>`, etc.) lands here
  // with a lowercase tag name and no registered component descriptor.
  // Render the whole subtree client-side as HTML — no SSR roundtrip,
  // no labelled fallback. Static (not inline-editable) for now.
  if (!source && isHtmlTag(name)) {
    // Raw HTML is sanitized AND rendered inside the opaque-origin sandbox —
    // defence in depth: even a payload that slips past the sanitizer cannot
    // reach this document's cookies or `__CONTENT_API_CLIENT__`. This block is
    // static (no descriptor, so `handleSelect` already no-ops); anchor
    // navigation is swallowed by ignoring the frame's `link` message.
    const rawHtml = sanitizeHtml(mdastToHtml(node));
    return (
      <div
        className={`conloca-generic-block conloca-generic-block--html${isSelected ? ' is-selected' : ''}`}
        onMouseDownCapture={handleSelect}
        onFocusCapture={handleSelect}
      >
        <ContentSandbox content={rawHtml} styles={sandboxStyles} />
      </div>
    );
  }

  // Text-kind components are inline glyphs (Icon, raw-HTML inline tags).
  // Wrapping them in a `<div>` would force a line break inside the
  // paragraph that contains them. Use `<span>` wrappers and a class
  // modifier so CSS can drop block-level styling for this path.
  if (isInline) {
    return (
      <span
        className={`conloca-generic-block conloca-generic-block--inline${isSelected ? ' is-selected' : ''}`}
        onMouseDownCapture={handleSelect}
        onFocusCapture={handleSelect}
        onClickCapture={handleAnchorClickInPreview}
        onAuxClickCapture={handleAnchorClickInPreview}
      >
        {tree && !error ? (
          <>
            <span
              ref={wrapperRef as unknown as React.RefObject<HTMLSpanElement>}
              className="conloca-generic-block__rendered"
            />
            {slotEl && createPortal(slot, slotEl)}
          </>
        ) : (
          <span className="conloca-generic-block__fallback" data-mdx-block={name}>
            <span className="conloca-generic-block__fallback-label">{name}</span>
            <span className="conloca-generic-block__fallback-body">{slot}</span>
          </span>
        )}
      </span>
    );
  }

  return (
    <div
      className={`conloca-generic-block${isSelected ? ' is-selected' : ''}`}
      onMouseDownCapture={handleSelect}
      onFocusCapture={handleSelect}
      onClickCapture={handleAnchorClickInPreview}
      onAuxClickCapture={handleAnchorClickInPreview}
    >
      {/* Wrapper that hosts the SSR'd HTML. The nested editor portals
          into the <conloca-slot> element inside this HTML. When no source
          is registered (unknown JSX tag, custom React/Vue component without
          a descriptor) or the SSR call fails, fall back to a labelled
          wrapper so the body stays editable and visual chrome at least
          shows the block's name. */}
      {tree && !error ? (
        <>
          <div ref={wrapperRef} className="conloca-generic-block__rendered" />
          {/* Leaf mode: one slot at the wrapper level, portaled with a
              single nested editor for the block's body. */}
          {slotEl && createPortal(slot, slotEl)}
          {/* Container/list slots: each child node OR list item gets
              a slot with `data-slot-id`. Portal a `ContainerSlotEditor`
              into each, scoped to that child's mdast subtree via path
              resolution. The same render path covers two cases —
              container components (CardGrid → Card children) and
              strict-slot list components (Steps → listItem children)
              where the slot markers are injected client-side post-SSR. */}
          {Array.from(containerSlots).map(([slotId, el]) =>
            createPortal(<ContainerSlotEditor key={slotId} path={slotIdToPath(slotId)} />, el),
          )}
        </>
      ) : (
        <div className="conloca-generic-block__fallback" data-mdx-block={name}>
          <span className="conloca-generic-block__fallback-label">{name}</span>
          <div className="conloca-generic-block__fallback-body">{slot}</div>
        </div>
      )}
    </div>
  );
}
