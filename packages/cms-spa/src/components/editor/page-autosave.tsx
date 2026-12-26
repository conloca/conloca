/** Puck's side of a visual page that saves by itself; put-writer.ts decides what is sent and when. */
import { type Config, type Data, type PuckApi, useGetPuck } from '@puckeditor/core';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Blocker } from 'react-router-dom';
import { flushOpenEditor } from '../../editor-flush.js';
import { isSaveCombo } from '../../frame/save-shortcut.js';
import { createLoadedProps, type FieldResolveListener, useShowInPuck } from '../../live/puck-binding.js';
import { SERVER_NOT_ANSWERING } from '../../utils/unanswered-save.js';
import { FieldConflictList } from '../conflicts/FieldConflictList.js';
import { FrameNotices } from '../notices/FrameNoticeRow.js';
import type { FrameNotice } from '../notices/frame-notices.js';
import { carryChange, type PutWriter, type WriterState } from './put-writer.js';

/** Puck records an undo step 250 ms after a change; a change from elsewhere shown before that would be missing in it. */
const QUIET_MS = 300;
/** How long leaving waits for the server before it asks. */
const LEAVE_WAIT_MS = 5_000;

export interface PuckAutosave extends FieldResolveListener {
  writer: PutWriter;
  /** Puck's onChange. */
  change(data: Data): void;
  /** How long until a change made elsewhere can be shown without getting in the way of one being typed. */
  busyFor(): number;
  /** Runs `show`, which puts the writer's page into Puck and answers what Puck holds then. */
  show(show: () => Data): void;
}

/** Feeds the writer with what the user changes in a Puck opened on `opened`, not with what Puck itself fills in. */
export function createPuckAutosave(writer: PutWriter, opened: Data): PuckAutosave {
  const loaded = createLoadedProps();
  let shown = opened;
  let showing = false;
  let resolving = 0;
  let quietAt = 0;
  return {
    writer,
    loadResolved: loaded.loadResolved,
    fieldResolveStarted() {
      resolving += 1;
      const arrived = writer.expectChange();
      // Puck hands the block over in the tasks right after its data (and that of the blocks in it) is there.
      return () =>
        void setTimeout(() => {
          resolving -= 1;
          quietAt = Date.now() + QUIET_MS;
          arrived();
        });
    },
    change(data) {
      if (showing) return;
      const edited = !loaded.explain(shown, data);
      shown = data;
      quietAt = Date.now() + QUIET_MS;
      writer.change(data, edited);
    },
    busyFor: () => (resolving > 0 ? QUIET_MS : Math.max(0, quietAt - Date.now())),
    show(show) {
      showing = true;
      try {
        shown = show();
      } finally {
        showing = false;
      }
      writer.change(shown, false);
    },
  };
}

/** The open editor's autosave for the parts inside <Puck>, whose overrides are module-stable; null with Save. */
export const PuckAutosaveContext = createContext<PuckAutosave | null>(null);

/**
 * Puts `next` into Puck and into each of its undo steps, so undoing takes back only what the user did. The selected
 * block stays selected where it is now.
 */
function replacePage(getPuck: () => PuckApi, next: Data, show: (data: Data) => void): Data {
  const { appState, dispatch, history, selectedItem } = getPuck();
  const steps = history.histories.map((step) => ({
    ...step,
    // Without Puck's indexes, which it then builds for the new data.
    state: { ui: step.state.ui, data: carryChange(appState.data, step.state.data, next) },
  }));
  history.setHistories(steps);
  // Setting the steps shows one of them; the page and the view as they are now follow.
  history.setHistoryIndex(history.index);
  dispatch({ type: 'setUi', ui: appState.ui, recordHistory: false });
  show(next);
  const at = selectedItem && getPuck().getSelectorForId(String(selectedItem.props.id));
  const was = appState.ui.itemSelector;
  if (was && (at?.index !== was.index || at?.zone !== was.zone))
    dispatch({ type: 'setUi', ui: { itemSelector: at ?? null }, recordHistory: false });
  return getPuck().appState.data;
}

/** Inside <Puck>: shows what the writer took in from elsewhere, once the user pauses. */
export function PuckAutosaveBridge(): null {
  const autosave = useContext(PuckAutosaveContext);
  const getPuck = useGetPuck();
  const show = useShowInPuck();
  useEffect(() => {
    if (!autosave) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bring = () => {
      clearTimeout(timer);
      if (!autosave.writer.waiting()) return;
      const wait = autosave.busyFor();
      if (wait > 0) {
        timer = setTimeout(bring, wait);
        return;
      }
      const next = autosave.writer.take();
      if (next) autosave.show(() => replacePage(getPuck, next, show));
    };
    const stop = autosave.writer.subscribe(bring);
    bring();
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [autosave, getPuck, show]);
  return null;
}

/** Cmd/Ctrl+S in `target` saves now, instead of opening the browser's save window. */
export function useAutosaveShortcut(target: Document | undefined, writer: PutWriter | undefined): void {
  useEffect(() => {
    if (!target || !writer) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSaveCombo(event)) return;
      event.preventDefault();
      void flushOpenEditor();
    };
    target.addEventListener('keydown', onKeyDown);
    return () => target.removeEventListener('keydown', onKeyDown);
  }, [target, writer]);
}

/**
 * Sends what is not saved yet before `blocker` lets go of the page, and then leaves. True when that did not work, or
 * takes too long, so that the editor asks.
 */
export function useSaveBeforeLeaving(writer: PutWriter | undefined, blocker: Blocker): boolean {
  const [asking, setAsking] = useState(false);
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  const destination = blocker.state === 'blocked' ? blocker.location.key : null;
  useEffect(() => {
    if (!writer || destination === null) return undefined;
    let current = true;
    const ask = () => current && setAsking(true);
    const timer = setTimeout(ask, LEAVE_WAIT_MS);
    // Not inside this effect, where a field cannot have its text rendered.
    const saving = Promise.resolve().then(flushOpenEditor);
    void saving.then(({ ok }) => {
      if (!ok) ask();
      else if (current && blockerRef.current.state === 'blocked') blockerRef.current.proceed();
    });
    return () => {
      current = false;
      clearTimeout(timer);
      setAsking(false);
    };
  }, [writer, destination]);
  return asking;
}

/** Above the canvas: why the page is not saved, and the fields changed here and elsewhere. */
export function AutosaveNotices({
  writer,
  state,
  answerLate,
  data,
  config,
}: {
  writer: PutWriter;
  state: WriterState;
  /** The last save still has no answer after a while. */
  answerLate?: boolean | undefined;
  data: Data;
  config: Config;
}) {
  const { status, refusal, conflicts } = state;
  const notices = useMemo<FrameNotice[]>(() => {
    const notSaved = { id: 'page-not-saved', kind: 'unsaved', alert: true } as const;
    if (refusal !== null) {
      const action = { label: 'Try again', run: () => void writer.flush() };
      return [{ ...notSaved, tone: 'danger', text: `Not saved: ${refusal}`, action }];
    }
    // An error without a refusal: no answer came, and the writer sends the page again by itself.
    if (status === 'error')
      return [{ ...notSaved, tone: 'warning', text: `Not saved: ${SERVER_NOT_ANSWERING}. Conloca keeps trying.` }];
    const text = "Still saving: the last save was sent, but the server hasn't answered yet. Conloca keeps waiting.";
    return status === 'saving' && answerLate ? [{ ...notSaved, tone: 'warning', text }] : [];
  }, [status, refusal, answerLate, writer]);
  return (
    <>
      <FrameNotices notices={notices} />
      {conflicts.length > 0 && (
        <div className="max-h-1/2 shrink-0 overflow-y-auto border-b border-line bg-overlay px-4 py-3">
          <FieldConflictList
            conflicts={[...conflicts]}
            data={data}
            config={config}
            sourceLabel={() => 'changed elsewhere'}
            theirsBy={() => 'The other version'}
            onPick={(anchor, choice) => writer.resolve(anchor, choice)}
          />
        </div>
      )}
    </>
  );
}
