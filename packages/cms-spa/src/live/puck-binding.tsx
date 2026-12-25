/**
 * Binds a Puck editor to its page's replica: the user's changes go into the doc keyed by block id, and changes made
 * elsewhere (a teammate, a restore, undo) come back into Puck without entering its history.
 */

import { mergeContent } from '@conloca/content-api/merge';
import { applyContentDiff, applyItemChanges, type ItemIds, readItemIds, serializeDoc } from '@conloca/content-api/ydoc';
import { Textarea } from '@conloca/ui';
import {
  type ComponentConfig,
  type Config,
  createUsePuck,
  type Data,
  type DefaultComponentProps,
  useGetPuck,
} from '@puckeditor/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type * as Y from 'yjs';
import { FrameNotices } from '../components/notices/FrameNoticeRow.js';
import type { FrameNotice } from '../components/notices/frame-notices.js';
import { type FrameLiveDoc, HELD_WRITE_FAILED, LOCAL_ORIGIN, useDocChannel } from './doc-channel.js';
import type { PresencePeer } from './messages.js';
import { createListUndo, interceptUndoKeys } from './undo.js';
import { usePresencePeers } from './use-live.js';

export function readPuckData(doc: Y.Doc): Data {
  return serializeDoc(doc).puckData;
}

const asFile = (puckData: Data) => ({ type: 'puck', content: { puckData } });

/**
 * Writes what changed from `shadow` (what Puck was showing, with `shadowIds`, the ids of its list items) to `data` (what
 * it shows now) into the doc, over whatever the doc holds that Puck has not been shown yet, so a remote change is never
 * reverted. Lists change item by item, by the ids the view showed; the rest is merged against the doc. Unchanged data
 * writes nothing. Returns the ids of `data`'s items, the next write's `shadowIds`. `beforeWrite` gets the `a:` arrays
 * the write touches, before it writes (undo scope). A throw writes nothing: `applyItemChanges` parses all of `data`
 * (a non-JSON value) and checks the doc's kind and shape before its first write, and what follows merges only JSON
 * it read back into a doc of that kind.
 */
export function writePuckChange(
  doc: Y.Doc,
  shadow: Data,
  shadowIds: ItemIds,
  data: Data,
  beforeWrite?: (names: string[]) => void,
): { ok: true; ids: ItemIds } | { ok: false; error: string } {
  try {
    let ids = shadowIds;
    doc.transact(() => {
      const written = applyItemChanges(
        doc,
        { puckData: shadow },
        shadowIds,
        { puckData: data },
        LOCAL_ORIGIN,
        beforeWrite,
      );
      ids = written.ids;
      const merged = mergeContent({
        kind: 'vxjson',
        base: asFile(shadow),
        ours: { type: 'puck', content: written.rest },
        theirs: asFile(readPuckData(doc)),
      }).value;
      const content = typeof merged === 'object' && merged !== null && !Array.isArray(merged) ? merged.content : null;
      const puckData =
        typeof content === 'object' && content !== null && !Array.isArray(content) ? content.puckData : null;
      // Never reached for an object merge; a null would throw after the item write, a partial write.
      if (typeof puckData !== 'object' || puckData === null || Array.isArray(puckData))
        throw new Error('merge lost the data');
      applyContentDiff(doc, { puckData }, LOCAL_ORIGIN);
    }, LOCAL_ORIGIN);
    return { ok: true, ids };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** One editor mount's binding to its replica. */
export interface PuckBinding {
  readonly live: FrameLiveDoc;
  /** This user's undo over the page's blocks and root. */
  readonly undo: Y.UndoManager;
  /** Marks the editor mounted; the returned release lets go of the doc once no mount is left (see `ListUndo.retain`). */
  retain(): () => void;
  /** The last data handed to Puck or received from it: what Puck shows. */
  readonly shadow: Data;
  /** Puck's onChange. A write that throws holds the replica; from then on the view keeps every change unwritten. */
  change(data: Data): void;
  /** The data to show after a change Puck did not make, or null while held (the view stays as the user left it). */
  reseed(): Data | null;
  /**
   * Has Puck show `resolved`, what resolveData made of the doc's blocks `stored`, as a load does: nothing is written.
   * False when the doc has changed since `stored` was read, so that `resolved` lacks a change. A held view stays.
   */
  showResolved(stored: Data, resolved: Data): boolean;
  /**
   * A field change starts resolveData (trigger `replace`) for block `id` (root: `''`) with the props Puck built at the
   * keystroke. Called then, synchronously, so the binding knows which props the user changed; the returned function
   * takes what resolveData answered, or null when it threw (Puck then hands nothing over).
   */
  fieldResolveStarted(id: string, props: Props, parentId?: string): (resolved: Props | null) => void;
  /** How many field changes the binding still waits on Puck to hand over. */
  fieldResolvesWaiting(): number;
}

export type Props = DefaultComponentProps;

/** The view of each held replica: its unwritten changes, which a remount must show again (the doc lacks them). */
const heldViews = new WeakMap<FrameLiveDoc, Data>();

/** An empty transaction under this origin makes the bridge re-seed Puck without writing anything. */
const RESHOW_ORIGIN = Symbol('live-puck-reshow');

/** The root's id among block ids; Puck itself calls it `root`. */
const ROOT_ID = '';

type Block = Data['content'][number];

/** A slot's value: a non-empty list of blocks. */
function isBlockList(value: Props[string]): value is Block[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item?.type === 'string' && typeof item?.props?.id === 'string')
  );
}

type MapProps = (id: string, props: Props) => Props;

/** `props` after `map`, then each block in its slots the same way, at every depth. */
function mapSlots(props: Props, map: MapProps): Props {
  let out: Props | null = null;
  for (const [key, value] of Object.entries(props)) {
    if (!isBlockList(value)) continue;
    const next = value.map((block) => mapBlock(block, map));
    if (!next.some((block, i) => block !== value[i])) continue;
    out ??= { ...props };
    out[key] = next;
  }
  return out ?? props;
}

function mapBlock(block: Block, map: MapProps): Block {
  const props = mapSlots(map(String(block.props.id), block.props), map);
  return props === block.props ? block : { ...block, props };
}

/** `data` with `map` applied to the root's props and every block's, slot blocks included (the parent first). */
function mapData(data: Data, map: MapProps): Data {
  const rootProps = data.root?.props ?? {};
  const root = mapSlots(map(ROOT_ID, rootProps), map);
  const content = data.content.map((block) => mapBlock(block, map));
  return { ...data, root: { ...data.root, props: root }, content };
}

/** Every block's props by id, the root's under `ROOT_ID`, slot blocks included. */
function propsById(data: Data): Map<string, Props> {
  const byId = new Map<string, Props>();
  mapData(data, (id, props) => {
    byId.set(id, props);
    return props;
  });
  return byId;
}

const same = (a: Props[string], b: Props[string]) => JSON.stringify(a) === JSON.stringify(b);

function sameProps(a: Props, b: Props): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => same(a[key], b[key]));
}

/** The keys whose values differ between `a` and `b`. */
function differing(a: Props, b: Props): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !same(a[key], b[key]));
}

/** A field change whose resolveData ran: the props the user changed, those resolveData derived, and the block Puck will hand over. */
interface FieldResolve {
  id: string;
  /** What the keystroke wrote: the block's props then, the props Puck built, and the keys the user set. */
  wrote: { before: Props; props: Props; keys: string[] };
  /** Set once resolveData answered: the block's props Puck's `replace` carries, and the props resolveData changed. */
  settled: { props: Props; derived: string[] } | null;
}

type SettledResolve = FieldResolve & { settled: NonNullable<FieldResolve['settled']> };

/** Block `id` among the slot children of `props`, at any depth. */
function childProps(props: Props, id: string): Props | undefined {
  for (const value of Object.values(props)) {
    if (!isBlockList(value)) continue;
    for (const block of value) {
      if (block.props.id === id) return block.props;
      const inner = childProps(block.props, id);
      if (inner) return inner;
    }
  }
  return undefined;
}

/**
 * The block a field change's `replace` hands over, as it is to be written: what Puck shows now (the doc, re-seeded)
 * plus the props resolveData derived. Puck builds that `replace` from the block as it was at the keystroke, so every
 * other prop it carries is a stale copy, and a change re-seeded meanwhile (a teammate's) must not be written back
 * over. The props the user set are not written again: they went into the doc at the keystroke, and a teammate may have
 * changed them since.
 */
function narrowed(shown: Props, resolve: SettledResolve): Props {
  const props: Props = { ...shown };
  for (const key of resolve.settled.derived) {
    if (key in resolve.settled.props) props[key] = resolve.settled.props[key];
    else Reflect.deleteProperty(props, key);
  }
  return props;
}

/**
 * Each block's and root's props in `shown` that `stored` lacks or holds otherwise, by id: what the load resolved or
 * defaulted. A doc that holds no page (`undefined`: its first write holds the replica) stores none.
 */
function unstoredProps(shown: Data, stored: Data | undefined): Map<string, Props> {
  const doc = stored ? propsById(stored) : new Map<string, Props>();
  const byId = new Map<string, Props>();
  for (const [id, props] of propsById(shown)) {
    const own = doc.get(id) ?? {};
    byId.set(id, Object.fromEntries(Object.entries(props).filter(([key, value]) => !same(own[key], value))));
  }
  return byId;
}

/** `next` with each block's and root's props Puck was shown kept under the doc's: Puck's view, the doc's changes in. */
function keepShownProps(next: Data, shown: Data): Data {
  const before = propsById(shown);
  return mapData(next, (id, props) => ({ ...before.get(id), ...props }));
}

/** `next` with each block's and root's `unstored` props kept under the doc's. */
function keepUnstoredProps(next: Data, unstored: Map<string, Props>): Data {
  return mapData(next, (id, props) => ({ ...unstored.get(id), ...props }));
}

/**
 * `data` in the shape Puck 0.23 holds it from its first state, so that reshape writes nothing: root as `root.props ||
 * root`, without the id `root` that it and resolveAllData give root, and `zones` always present (`{}` when the file has
 * none). Without `zones`, the user's first change also writes Puck's `zones: {}`; an Undo takes it out again, and
 * Puck's echo of the re-seed then writes it back as a new change of this user's, which empties the redo stack.
 */
function withPuckRoot(data: Data): Data {
  const props = { ...(data.root.props ?? data.root) };
  Reflect.deleteProperty(props, 'id');
  return { ...data, root: { ...data.root, props }, zones: data.zones ?? {} };
}

/**
 * `shown` is what Puck was handed on load; `prepare` gives a re-seed the load's shape (default props). Resolved props
 * the doc did not hold as shown at load stay as the load showed them, under the doc's values. Not as Puck shows them
 * since: a prop the doc loses (Undo of its first set, a teammate's delete) must leave the view, not stay at its last
 * value.
 *
 * A field change's entry lives until Puck hands its block over (that and every older settled entry of the block go),
 * its block leaves the doc, or its resolveData throws: never on a timer, since Puck hands the block over only once
 * every slot child it resolves again has answered, however long their fetches take.
 */
export function createPuckBinding(
  live: FrameLiveDoc,
  shown: Data = readPuckData(live.doc),
  prepare: (data: Data) => Data = (data) => data,
): PuckBinding {
  const shape = (data: Data) => withPuckRoot(prepare(data));
  let unstored = unstoredProps(withPuckRoot(shown), readPuckData(live.doc));
  /** What `showResolved` took, for the re-seed it asks for. */
  let resolvedView: { stored: Data; shown: Data } | null = null;
  let shadow = heldViews.get(live) ?? withPuckRoot(shown);
  /** The ids of `shadow`'s list items; lists the doc does not hold (resolved defaults) have none. */
  let shadowIds = readItemIds(live.doc);
  /**
   * What waiting field changes wrote, with its ids, while Puck has handed nothing over since: the next keystroke's write
   * base (`shadow` stays what Puck shows). Without it a second keystroke re-inserts the item the first one inserted.
   */
  let typed: { data: Data; ids: ItemIds } | null = null;
  /** Field changes waiting on resolveData, or settled and waiting for Puck to hand their block over. */
  let resolves: FieldResolve[] = [];
  const keep = (kept: (resolve: FieldResolve) => boolean) => {
    resolves = resolves.filter(kept);
  };
  /** `data` with each settled field change's `replace` narrowed (and consumed); null when none was handed over. */
  const narrowFieldChanges = (data: Data): Data | null => {
    const showing = propsById(shadow);
    let changed = false;
    const seen = new Set<string>();
    const next = mapData(data, (id, props) => {
      seen.add(id);
      const resolve = resolves.find(
        (candidate): candidate is SettledResolve =>
          candidate.id === id && candidate.settled !== null && sameProps(candidate.settled.props, props),
      );
      const current = showing.get(id);
      if (!resolve || !current) return props;
      const at = resolves.indexOf(resolve);
      // Older settled entries of the block go with it. Older pending ones stay: an older resolve that answers after
      // this handover still brings a late replace, built from its own keystroke, and only its entry narrows it (an
      // unmatched one would revert the teammate's values and the user's newer edit). Correctness over a tighter bound:
      // only a resolveData that never answers keeps its entry for good, and Puck's own pending promise holds that call
      // in memory anyway.
      keep((other) => resolves.indexOf(other) > at || other.id !== id || other.settled === null);
      // A prop resolveData now clears is written as no key: the load's value must not come back with a re-seed.
      const cleared = resolve.settled.derived.filter((key) => resolve.settled.props[key] === undefined);
      if (cleared.length > 0) {
        const kept = { ...unstored.get(id) };
        for (const key of cleared) Reflect.deleteProperty(kept, key);
        unstored.set(id, kept);
      }
      const out = narrowed(current, resolve);
      // A re-seed is needed only when Puck shows something other than what is written.
      if (!sameProps(out, props)) changed = true;
      return out;
    });
    // A block that is gone never comes back as a replace: its waiting changes go with it.
    keep((resolve) => seen.has(resolve.id));
    return changed ? next : null;
  };
  // Block props live in the doc-level `blocks` map: scoping `puck` alone would not undo them.
  const listUndo = createListUndo(live.doc, ['puck', 'blocks']);
  /** Writes `data` over what Puck showed (`before`, with its ids); returns `data`'s ids, or null when it held. */
  const write = (before: Data, beforeIds: ItemIds, data: Data): ItemIds | null => {
    if (live.held) return null;
    const written = writePuckChange(live.doc, before, beforeIds, data, (names) => listUndo.track(names));
    if (written.ok) return written.ids;
    console.error('[live] could not write a Puck change', written.error);
    live.hold(HELD_WRITE_FAILED);
    return null;
  };
  return {
    live,
    get undo() {
      return listUndo.undo;
    },
    retain: () => listUndo.retain(),
    get shadow() {
      return shadow;
    },
    change(handed) {
      const fixed = narrowFieldChanges(handed);
      const wasTyped = typed !== null;
      typed = null;
      const before = shadow;
      // What Puck shows, stale copies of a late replace included: a change built on it before the re-seed lands
      // differs from it only in what the user did.
      shadow = handed;
      const ids = write(before, shadowIds, fixed ?? handed);
      if (ids) {
        shadowIds = ids;
        // Another block's change lacks the keystrokes a waiting resolve wrote; the doc holds them, so it is the next
        // keystroke's base (as a re-seed's), or that keystroke inserts again what they inserted. With what Puck shows
        // kept, keys the doc lost included: the keystroke is built on that view, and would write them back.
        if (wasTyped && resolves.length > 0)
          typed = { data: shape(keepShownProps(readPuckData(live.doc), handed)), ids: readItemIds(live.doc) };
        // Puck still shows the stale copies: a re-seed shows it the doc again.
        if (fixed) live.doc.transact(() => {}, RESHOW_ORIGIN);
        return;
      }
      heldViews.set(live, handed);
    },
    reseed() {
      if (live.held) return null;
      const stored = readPuckData(live.doc);
      shadow =
        resolvedView && same(resolvedView.stored, stored)
          ? resolvedView.shown
          : shape(keepUnstoredProps(stored, unstored));
      resolvedView = null;
      typed = null;
      shadowIds = readItemIds(live.doc);
      return shadow;
    },
    showResolved(stored, resolved) {
      if (live.held) return true;
      if (!same(stored, readPuckData(live.doc))) return false;
      resolvedView = { stored, shown: withPuckRoot(resolved) };
      unstored = unstoredProps(resolvedView.shown, stored);
      live.doc.transact(() => {}, RESHOW_ORIGIN);
      return true;
    },
    fieldResolveStarted(id, props, parentId) {
      // Puck resolves a slot child again during its parent's update, with the child as the parent held it at the
      // keystroke: not the user's change, and the parent's late replace takes the children from what Puck shows.
      const parent =
        parentId === undefined ? undefined : resolves.find((other) => other.id === parentId && other.settled);
      const held = parent?.settled ? childProps(parent.settled.props, id) : undefined;
      if (held && sameProps(held, props)) return () => {};
      const before = propsById(shadow).get(id) ?? {};
      const keys = differing(props, before);
      // Written now, over what Puck showed at the keystroke (and the keystrokes before it Puck has not handed over):
      // whatever its delayed replace carries, the edit is in.
      const base = typed ?? { data: shadow, ids: shadowIds };
      const data = mapData(base.data, (block, own) => (block === id ? props : own));
      const ids = write(base.data, base.ids, data);
      if (ids) typed = { data, ids };
      const resolve: FieldResolve = { id, wrote: { before, props, keys }, settled: null };
      // Kept until Puck hands its block over, its resolveData throws, or its block goes: a late replace that finds no
      // entry would write its stale copies back.
      resolves = [...resolves, resolve];
      return (resolved) => {
        if (resolved === null) {
          keep((other) => other !== resolve);
          takeBack(resolve);
          return;
        }
        const settledProps = { ...props, ...resolved };
        resolve.settled = { props: settledProps, derived: differing(settledProps, props) };
      };
    },
    fieldResolvesWaiting: () => resolves.length,
  };

  /**
   * Puck applies nothing when resolveData throws (the field shows the typing until it loses focus): take back what
   * the keystroke wrote, where no one changed it since.
   */
  function takeBack(resolve: FieldResolve): void {
    const { before, props, keys } = resolve.wrote;
    const doc = readPuckData(live.doc);
    const now = propsById(doc).get(resolve.id);
    if (!now) return;
    const restored: Props = { ...now };
    for (const key of keys) {
      if (!same(now[key], props[key])) continue;
      if (key in before) restored[key] = before[key];
      else Reflect.deleteProperty(restored, key);
    }
    write(
      doc,
      readItemIds(live.doc),
      mapData(doc, (block, own) => (block === resolve.id ? restored : own)),
    );
  }
}

/** What hears of the resolveData runs of an editor's blocks. */
export interface FieldResolveListener extends Pick<PuckBinding, 'fieldResolveStarted'> {
  /** Puck loaded block `id` (root: `''`) again as the page opened, which gave it `props` it was not opened with. */
  loadResolved?(id: string, props: Props): void;
}

/**
 * `config` with every resolveData reporting the field changes that run it (trigger `replace`) to the binding, at the
 * keystroke and once it answers, and what a load changed; every other trigger (insert, move, force) is passed through
 * untouched.
 */
export function trackFieldResolves(config: Config, binding: () => FieldResolveListener | null): Config {
  // Synchronous with the keystroke: Puck calls resolveData before its first await (resolveComponentData).
  const started = (props: Props | undefined, trigger: string, parent: { props?: Props } | null | undefined) => {
    if (trigger !== 'replace') return undefined;
    const parentId = typeof parent?.props?.id === 'string' ? parent.props.id : undefined;
    const id = typeof props?.id === 'string' ? props.id : ROOT_ID;
    return binding()?.fieldResolveStarted(id, props ?? {}, parentId);
  };
  const loaded = (props: Props | undefined, trigger: string, resolved: Props | undefined) => {
    if (trigger !== 'load' || !resolved) return;
    const own = props ?? {};
    const keys = Object.keys(resolved).filter((key) => !same(own[key], resolved[key]));
    if (keys.length === 0) return;
    const id = typeof own.id === 'string' ? own.id : ROOT_ID;
    binding()?.loadResolved?.(id, Object.fromEntries(keys.map((key) => [key, resolved[key]])));
  };
  const track = (resolveData: ResolveData | undefined): ResolveData | undefined =>
    resolveData &&
    (async (data, params) => {
      const settle = started(data.props, params.trigger, params.parent);
      try {
        const result = await resolveData(data, params);
        settle?.(result.props ?? {});
        loaded(data.props, params.trigger, result.props);
        return result;
      } catch (error) {
        settle?.(null);
        throw error;
      }
    });
  const trackRoot = (resolveData: RootResolveData | undefined): RootResolveData | undefined =>
    resolveData &&
    (async (data: Parameters<RootResolveData>[0], params: Parameters<RootResolveData>[1]) => {
      const settle = started(data.props, params.trigger, params.parent);
      try {
        const result = await resolveData(data, params);
        settle?.(result.props ?? {});
        loaded(data.props, params.trigger, result.props);
        return result;
      } catch (error) {
        settle?.(null);
        throw error;
      }
    });
  const { root } = config;
  return {
    ...config,
    ...(root ? { root: { ...root, resolveData: trackRoot(root.resolveData) } } : {}),
    components: Object.fromEntries(
      Object.entries(config.components).map(([name, component]) => [
        name,
        { ...component, resolveData: track(component.resolveData) },
      ]),
    ),
  };
}

/** Tells the changes Puck makes by loading a page's blocks again as it opens from the user's. */
export interface LoadedProps extends Required<Pick<FieldResolveListener, 'loadResolved'>> {
  /** Whether `after` differs from `before` only in what loading put into blocks; each load counts once. */
  explain(before: Data, after: Data): boolean;
}

function filledZones(data: Data) {
  return Object.entries(data.zones ?? {}).filter(([, blocks]) => blocks.length > 0);
}

export function createLoadedProps(): LoadedProps {
  const loaded = new Map<string, Props>();
  // The blocks of a slot are compared on their own, so in their parent only which ones there are counts.
  const own = (props: Props): Props =>
    Object.fromEntries(
      Object.entries(props).map(([key, value]) => [
        key,
        isBlockList(value) ? value.map((block) => block.props.id) : value,
      ]),
    );
  return {
    loadResolved: (id, props) => void loaded.set(id, props),
    explain(before, after) {
      if (!same(filledZones(before), filledZones(after))) return false;
      if (!same(own({ content: before.content }).content, own({ content: after.content }).content)) return false;
      const was = propsById(before);
      let explained = true;
      for (const [id, props] of propsById(after)) {
        const load = loaded.get(id);
        const changed = differing(own(was.get(id) ?? {}), own(props));
        const isLoaded = (key: string) => load !== undefined && key in load && same(load[key], props[key]);
        // Puck gives the root an id of its own.
        if (!changed.every((key) => isLoaded(key) || (id === ROOT_ID && key === 'id'))) explained = false;
        if (load && Object.keys(load).every(isLoaded)) loaded.delete(id);
      }
      return explained;
    },
  };
}

type ResolveData = NonNullable<ComponentConfig['resolveData']>;
type RootResolveData = NonNullable<NonNullable<Config['root']>['resolveData']>;

const PuckBindingContext = createContext<PuckBinding | null>(null);

/** Puck's overrides are module-stable, so the parts inside <Puck> read the binding from here. */
export function PuckBindingProvider({ binding, children }: { binding: PuckBinding | null; children: ReactNode }) {
  return <PuckBindingContext.Provider value={binding}>{children}</PuckBindingContext.Provider>;
}

/** The binding the editor gave <Puck>, or null on a page saved with Save. */
export function usePuckBinding(): PuckBinding | null {
  return useContext(PuckBindingContext);
}

const usePuck = createUsePuck();

/** Inside <Puck>: shows page data Puck did not make, outside its history, with the focused field and its caret kept. */
export function useShowInPuck(): (data: Data) => void {
  const dispatch = usePuck((state) => state.dispatch);
  const getPuck = useGetPuck();
  const refocus = useRef(0);
  useEffect(() => () => cancelAnimationFrame(refocus.current), []);
  return useCallback(
    (data) => {
      const { field } = getPuck().appState.ui;
      dispatch({ type: 'setData', data: () => data, recordHistory: false });
      if (!field.focus) return;
      const active = document.activeElement;
      // Puck's rich text editor (side panel: a contenteditable; inline: the canvas iframe, field `…::inline`) shows
      // the store's value anyway, and drops its own keys while the store says unfocused: it is left alone.
      if (
        active instanceof HTMLElement &&
        (active.isContentEditable || (active instanceof HTMLIFrameElement && field.focus.endsWith('::inline')))
      )
        return;
      // Any other field Puck names keeps its own value (it syncs only while its store says unfocused), also when the
      // name is stale: unfocus it there for one render so it shows the change.
      dispatch({ type: 'setUi', ui: { field: { ...field, focus: null } } });
      // Focused again only while nothing else set the focus and the same element still has it: a field left in that
      // frame (or one never focused, with the page's body active) stays unfocused, so it keeps showing changes.
      refocus.current = requestAnimationFrame(() => {
        if (
          getPuck().appState.ui.field.focus === null &&
          active !== null &&
          active !== document.body &&
          document.activeElement === active
        )
          dispatch({ type: 'setUi', ui: { field } });
      });
    },
    [dispatch, getPuck],
  );
}

/**
 * Inside <Puck>: shows each change Puck did not make (a teammate's, a restore, undo) once per frame, outside Puck's
 * history; reports the selected block to teammates; routes the undo keys of the editor window to this user's undo.
 */
export function PuckLiveBridge(): null {
  const binding = useContext(PuckBindingContext);
  const channel = useDocChannel();
  const show = useShowInPuck();
  const selected = usePuck((state) => state.selectedItem?.props.id ?? null);

  useEffect(() => {
    if (binding) channel?.setSelection(binding.live.docKey, typeof selected === 'string' ? selected : null);
  }, [binding, channel, selected]);

  useEffect(() => {
    if (!binding) return undefined;
    let frame = 0;
    const onTransaction = (transaction: Y.Transaction) => {
      if (transaction.origin === LOCAL_ORIGIN || frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const data = binding.reseed();
        if (!data) return;
        show(data);
      });
    };
    binding.live.doc.on('afterTransaction', onTransaction);
    const stopKeys = interceptUndoKeys([window], binding.undo);
    return () => {
      binding.live.doc.off('afterTransaction', onTransaction);
      cancelAnimationFrame(frame);
      stopKeys();
    };
  }, [binding, show]);
  return null;
}

/** Routes the canvas iframe's undo keys to this user's undo; re-runs when Puck replaces the iframe. */
export function useCanvasUndoKeys(canvas: Document | undefined): void {
  const binding = useContext(PuckBindingContext);
  useEffect(() => {
    const view = canvas?.defaultView;
    if (!binding || !view) return undefined;
    return interceptUndoKeys([view], binding.undo);
  }, [binding, canvas]);
}

/** The peers selecting each block of `docKey`, by block id. */
export function usePeerOutlines(docKey: string): Record<string, PresencePeer[]> {
  const peers = usePresencePeers(docKey);
  return useMemo(() => {
    const byBlock: Record<string, PresencePeer[]> = {};
    for (const peer of peers) {
      const { blockId } = peer.selection;
      if (blockId !== null) byBlock[blockId] = [...(byBlock[blockId] ?? []), peer];
    }
    return byBlock;
  }, [peers]);
}

/** A stable colour per user, so each teammate's outline reads the same everywhere. */
function peerColour(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return `hsl(${hash} 70% 45%)`;
}

const NO_DOC = '';

/** Puck's `componentOverlay`: outlines a block a teammate has selected, with their name. */
export function PeerOutline({ children, componentId }: { children: ReactNode; componentId: string }) {
  const binding = useContext(PuckBindingContext);
  const peer = usePeerOutlines(binding?.live.docKey ?? NO_DOC)[componentId]?.[0];
  if (!peer) return <>{children}</>;
  const colour = peerColour(peer.user.id);
  return (
    <>
      {children}
      <div
        aria-hidden="true"
        data-peer-outline={peer.user.id}
        style={{ position: 'absolute', inset: 0, outline: `2px solid ${colour}`, pointerEvents: 'none' }}
      >
        <span
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            background: colour,
            color: 'white',
            fontSize: '11px',
            padding: '0 4px',
          }}
        >
          {peer.user.name}
        </span>
      </div>
    </>
  );
}

/** While the replica is held, a pinned frame notice: the editor is read-only, and the user's view can be copied out. */
export function PuckHeldNotice({ binding }: { binding: PuckBinding }) {
  const channel = useDocChannel();
  // The view the user copies keeps changing while held, so the text is read at the click, not at render.
  const [refused, setRefused] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // The field may mount in the frame row after this renders, so it selects itself as it mounts.
  const selectField = useCallback((field: HTMLTextAreaElement | null) => {
    field?.focus();
    field?.select();
  }, []);
  if (!binding.live.held) return <FrameNotices notices={[]} />;
  const copy = async () => {
    const text = JSON.stringify({ puckData: binding.shadow }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setRefused(null);
      setCopied(true);
    } catch {
      setCopied(false);
      setRefused(text);
    }
  };
  const notice: FrameNotice = {
    id: 'puck-held',
    kind: 'held',
    tone: 'warning',
    alert: true,
    text: channel?.held() ?? HELD_WRITE_FAILED,
    action: { label: copied ? 'Copied' : 'Copy changes', run: () => void copy() },
    ...(refused === null
      ? {}
      : {
          body: (
            <div className="flex w-full flex-col gap-2 pb-2">
              <Textarea
                key={refused}
                readOnly
                rows={4}
                aria-label="Your changes"
                value={refused}
                ref={selectField}
                className="font-[family-name:var(--conloca-ds-font-mono)]"
              />
              <p className="text-xs leading-4 text-danger">Copy failed. The text is selected.</p>
            </div>
          ),
        }),
  };
  return <FrameNotices notices={[notice]} />;
}
