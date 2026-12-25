import type { DataContext } from '@conloca/content-api-client';
import { type Config, createUsePuck, type Data, resolveAllData, useGetPuck } from '@puckeditor/core';
import { createContext, useContext, useEffect, useRef } from 'react';
import { readPuckData, usePuckBinding } from '../../live/puck-binding.js';
import { mergeDefaultProps } from '../../merge-default-props.js';

/** What the open editor's blocks are resolved with. */
export interface BoundData {
  config: Config;
  metadata: DataContext | undefined;
  /** The context the data Puck mounted on was resolved with; it can be older than `metadata` by then. */
  resolvedWith: DataContext | undefined;
  /** Runs `show`, whose change to Puck's data is not the author's. */
  withoutEdit(show: () => void): void;
}

const BoundDataContext = createContext<BoundData | null>(null);

/** Puck's overrides are module-stable, so the part inside <Puck> reads this from here. */
export const BoundDataProvider = BoundDataContext.Provider;

const usePuck = createUsePuck();

/** Whether both contexts bind the same data. The page itself does not count: blocks read it from `puck.metadata`. */
function bindsSame(a: DataContext | undefined, b: DataContext | undefined): boolean {
  return a?.collections === b?.collections && a?.pages === b?.pages;
}

/**
 * Inside <Puck>: when the data the page's route binds changes, resolves the blocks as they are now, unsaved edits
 * included, and shows the result in place. Puck reads its `data` only as it mounts, and a new mount would drop the
 * edits, the selection and the undo history.
 */
export function PuckBoundDataBridge(): null {
  const bound = useContext(BoundDataContext);
  const binding = usePuckBinding();
  const getPuck = useGetPuck();
  const latest = useRef(bound);
  latest.current = bound;
  const shownWith = useRef(bound?.resolvedWith);
  /** Undo steps recorded before the bound data changed: a step back to one shows the old data again. */
  const outdated = useRef(new WeakSet<Data>());
  const steppedBack = usePuck((state) => outdated.current.has(state.appState.data));
  const mounted = useRef(false);
  const running = useRef(false);
  const metadata = bound?.metadata;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: new bound data and a step back to older data are the events; the rest is read when it runs.
  useEffect(() => {
    /** Resolves again until neither the blocks nor the bound data changed meanwhile, so an edit made in between stays. */
    const refresh = async (from: BoundData): Promise<void> => {
      running.current = true;
      const before = binding ? readPuckData(binding.live.doc) : getPuck().appState.data;
      let resolved: Data | null = null;
      try {
        resolved = await resolveAllData(mergeDefaultProps(before, from.config), from.config, from.metadata);
      } catch (error) {
        // What is on screen stays.
        console.error('[PageEditor] could not refresh the bound data:', error);
      }
      running.current = false;
      const now = latest.current;
      if (!mounted.current || !now) return;
      if (!bindsSame(from.metadata, now.metadata)) return refresh(now);
      if (!resolved) return;
      const shown = resolved;
      if (binding) {
        if (!binding.showResolved(before, shown)) return refresh(now);
      } else {
        const { appState, history, dispatch } = getPuck();
        if (appState.data !== before) return refresh(now);
        // The step for the latest edit is recorded a moment after it, with the data as it is now.
        outdated.current.add(before);
        for (const { state } of history.histories) if (state.data) outdated.current.add(state.data);
        now.withoutEdit(() => dispatch({ type: 'setData', data: () => shown, recordHistory: false }));
      }
      shownWith.current = from.metadata;
    };
    if (bound && !running.current && (steppedBack || !bindsSame(shownWith.current, metadata))) void refresh(bound);
  }, [metadata?.collections, metadata?.pages, steppedBack]);
  return null;
}
