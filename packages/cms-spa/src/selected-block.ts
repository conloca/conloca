import type { DraftRequest } from '@conloca/mdx';
import type { JsonValue } from '@conloca/mdx/render';
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { notifyEditorDirtyChanged } from './editor-dirty-event.js';
import type { MdxJsxComponentDescriptor } from './mdx-components.js';

/**
 * Shared registry of the currently-selected MDX JSX block in the editor.
 *
 * The block (`GenericBlock`) is inside the MDXEditor realm and has access
 * to its render-scoped hooks (`useMdastNodeUpdater`, `useLexicalNodeRemove`).
 * The side panel needs to read the block's props AND push changes back
 * through those same hooks, but it lives OUTSIDE the editor's render
 * scope, so it can't call those hooks itself.
 *
 * The bridge: when a block becomes selected, it publishes a small record
 * to this registry — descriptor + current attribute map + bound closures
 * over its own updaters. The panel subscribes, renders the descriptor's
 * `props` as form fields, and calls the closures on change. Updates flow
 * back through the same path inline editing used.
 *
 * Mirrors the `siteStyles` / `mdxComponents` window-state pattern so HMR
 * and SSR work consistently.
 */

export interface SelectedBlock {
  /** Stable per-block identity — the owning Lexical node's `getKey()`.
   * Used to compare "am I the selected block?" across re-renders without
   * tripping on closure-identity changes (`useLexicalNodeRemove` returns
   * a fresh function every render, so we can't compare by callback). */
  key: string;
  /** Tag name (eg 'Aside'). Used as the panel heading. */
  name: string;
  /** Descriptor providing the prop schema. */
  descriptor: MdxJsxComponentDescriptor;
  /** Current attribute values from the mdast node. */
  attrs: Record<string, unknown>;
  /** Apply a prop change. Wrapped by the owning block over its updater.
   * Accepts strings (text props), booleans (checkbox props), numbers
   * (numeric inputs), lists and objects (JSON expressions), or
   * `null`/`undefined` (remove the attribute).
   * The block routes the value through `writeAttribute` which picks
   * the right mdast shape — string literal, JSX shorthand, or
   * expression. */
  onPropChange: (name: string, value: JsonValue | null | undefined) => void;
  /** The author left this field (Enter or a real blur) after typing in it, or the window lost focus with typed text in
   * it: write the value and anything derived from it in one step. Calls from one visit to the field get the same
   * `visit`, a new symbol each visit; the window losing focus does not end the visit, so what a call derived may be made
   * again from the value a later call of the same visit hands over. Without it, the panel writes the value through
   * `onPropChange`. */
  onFieldLeft?: (name: string, value: JsonValue | null | undefined, visit: symbol) => void;
  /** Remove the block from the document. */
  onRemove: () => void;
}

/** A field's typed text that is not written yet; answers whether it holds any (see `trackDraft`). */
type Draft = (request: DraftRequest) => boolean;

interface SharedState {
  selected: SelectedBlock | null;
  subscribers: Set<(next: SelectedBlock | null) => void>;
  /** Optional: state made by an older copy of this module has none. */
  drafts?: Set<Draft>;
  /** The document of each co-editing binding open now (see `markLiveEditing`); optional as `drafts` is. */
  liveIn?: Document[];
}

declare global {
  interface Window {
    __CONLOCA_SELECTED_BLOCK__?: SharedState;
  }
}

/**
 * When the editor mounts in the parent SPA tree, the block lives
 * in the iframe's window but the side panel reading the selection
 * lives in the parent. To keep one registry shared across both, prefer
 * `window.parent` whenever it's a different same-origin window — the
 * editor-side writes hit the parent's set and the parent-side hook
 * picks them up. Standalone (top-window) usage falls through to the
 * current window unchanged.
 */
function getRegistryHost(): Window | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    if (window.parent && window.parent !== window) {
      // Cross-origin access throws — gate access with the try/catch
      // and fall back to the local window if the parent isn't ours.
      void window.parent.document;
      return window.parent;
    }
  } catch {
    return window;
  }
  return window;
}

function getState(): SharedState {
  const host = getRegistryHost();
  if (!host) return { selected: null, subscribers: new Set() };
  if (!host.__CONLOCA_SELECTED_BLOCK__) {
    host.__CONLOCA_SELECTED_BLOCK__ = { selected: null, subscribers: new Set() };
  }
  return host.__CONLOCA_SELECTED_BLOCK__;
}

/** Replace the currently-selected block. Pass `null` to clear. */
export function setSelectedBlock(next: SelectedBlock | null): void {
  const state = getState();
  state.selected = next;
  state.subscribers.forEach((fn) => {
    fn(next);
  });
}

/** Read synchronously. */
export function getSelectedBlock(): SelectedBlock | null {
  return getState().selected;
}

/**
 * Subscribe to the current selection in a React component. Returns `null`
 * when nothing is selected.
 */
export function useSelectedBlock(): SelectedBlock | null {
  const [selected, setSelected] = useState<SelectedBlock | null>(() => getState().selected);

  useEffect(() => {
    const state = getState();
    if (state.selected !== selected) setSelected(state.selected);
    state.subscribers.add(setSelected);
    return () => {
      state.subscribers.delete(setSelected);
    };
  }, [selected]);

  return selected;
}

/**
 * Registers a field while it may hold typed text that it writes only when it is left (the side panel's fields, and a
 * block's inline prop and list-item fields, which while co-edited also write as they are typed; the filename above a
 * code block; an image address; a tag) or confirmed (a link dialog typed in, which writes only as the author saves).
 * Every save has them all written first ({@link saveDrafts}). The co-editing binding does before a teammate's change
 * rebuilds the block they write to, and before the editor closes. The author may be in the middle of typing then: a
 * field leaves its text and caret alone, and does not finish what they still have to confirm (a tag, a link). `draft`
 * must do nothing when nothing is typed, and answers whether it held any typed text. Until it is written, that text
 * counts as unsaved (`isOpenEditorDirty`), and an editor on local files keeps the text around the field.
 * Returns the release.
 */
export function trackDraft(draft: Draft): () => void {
  const state = getState();
  state.drafts ??= new Set();
  const drafts = state.drafts;
  drafts.add(draft);
  // Adding them again changes nothing. Focus leaving a field writes its text, or drops it. Captured: Lexical keeps the
  // input events of the fields inside its text from the document.
  document.addEventListener('input', fieldChanged, true);
  document.addEventListener('focusout', fieldChanged, true);
  draftsChanged();
  return () => {
    drafts.delete(draft);
    draftsChanged();
  };
}

function fieldChanged(): void {
  if (getState().drafts?.size) draftsChanged();
}

/** Tells whoever shows the save state that a field took or gave up typed text, once the field itself has handled it. */
export function draftsChanged(): void {
  setTimeout(notifyEditorDirtyChanged);
}

/** Whether a field holds typed text that is not written yet; see `trackDraft`. */
export function holdsDrafts(): boolean {
  for (const draft of getState().drafts ?? []) if (draft('check')) return true;
  return false;
}

/** Has every tracked draft written that needs no confirming, and answers whether any held typed text; see `trackDraft`. */
export function commitDrafts(): boolean {
  let wrote = false;
  for (const draft of getState().drafts ?? []) if (draft('write')) wrote = true;
  if (wrote) draftsChanged();
  return wrote;
}

/**
 * Writes every tracked draft as the author saves, and renders the text with them in it, so that the save right after
 * this sends them. Answers whether there were any. Not for effects or renders.
 */
export function saveDrafts(): boolean {
  if (!holdsDrafts()) return false;
  flushSync(() => {
    for (const draft of getState().drafts ?? []) draft('save');
  });
  notifyEditorDirtyChanged();
  return true;
}

/** {@link saveDrafts}, over once a visual page has them too: Puck hands a field's text over in a later task. */
export async function saveDraftsSettled(): Promise<void> {
  if (saveDrafts()) await new Promise((resolve) => setTimeout(resolve));
}

/**
 * Marks the editor as co-edited while its binding is open: prop fields (the side panel's and those typed in place) and
 * list items then write as they are typed, so teammates see it and no way out of the page drops it. Otherwise they
 * write once the field is left, one undo step per visit.
 * Returns the release.
 */
export function markLiveEditing(): () => void {
  const state = getState();
  state.liveIn = [...openDocuments(state.liveIn), document];
  return () => {
    const at = state.liveIn?.indexOf(document) ?? -1;
    if (at >= 0) state.liveIn?.splice(at, 1);
  };
}

export function isLiveEditing(): boolean {
  return openDocuments(getState().liveIn).length > 0;
}

/**
 * The registry can sit on the parent window, which outlives a frame dropped with its editor still open: that editor's
 * binding never releases, and must not leave every later editor in the parent writing its fields as they are typed.
 */
function openDocuments(documents: Document[] = []): Document[] {
  return documents.filter((doc) => doc.defaultView !== null);
}
