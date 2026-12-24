/**
 * Pictures pasted as image data. The text holds a short temporary address for each while it uploads, then its own link;
 * a picture that could not be uploaded is taken out. The address may be anywhere by then: moved by a teammate, undone,
 * or back with a redo. So what became of each is kept, and whoever shows the address puts the picture in its place.
 */

import { draftMediaRef, IMAGE_EXTENSION_MIME } from '@conloca/content-api-client';
import * as Y from 'yjs';
import { loadFailureMessage } from '../components/editor/load-failure-message.js';
import type { ToastErrorEvent } from '../components/toast.js';
import { notifyEditorDirtyChanged, uploadingPictures } from '../editor-flush.js';
import { createEditorReplica, deleteStranded, type EditorReplica, syncEditorReplica } from './markdown-binding.js';

/**
 * A temporary address is a draft image's, of an upload that never was: publishing the page it is left on is refused,
 * naming it, as for any draft image that is gone.
 */
const TEMPORARY = new RegExp(draftMediaRef('pasted-picture-[\\da-f-]+\\.png'));

/** The link each temporary address became, or null for a picture that could not be uploaded. */
const settledPictures = new Map<string, string | null>();
const settledListeners = new Set<() => void>();

const TOAST_ERROR: ToastErrorEvent = 'conloca:toast-error';

/** Calls `listener` each time an upload ends, either way. */
export function onPictureSettled(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** What `address` became: its link, null when it could not be uploaded, undefined while neither is known. */
export function settledPicture(address: string): string | null | undefined {
  return settledPictures.get(address);
}

export function holdsSettledPicture(text: string): boolean {
  return [...settledPictures.keys()].some((address) => text.includes(address));
}

/** Whether `text` holds a picture still on its way up, or left behind by an editor that closed before it ended. */
export function holdsUnfinishedPicture(text: string): boolean {
  return TEMPORARY.test(text);
}

/** The file `data` (a `data:` address) holds. */
async function pictureFile(data: string, name: string, type: string): Promise<File> {
  const comma = data.indexOf(',');
  const body = data.slice(comma + 1);
  const content = body.includes('%') ? decodeURIComponent(body) : body;
  if (!/;\s*base64$/i.test(data.slice(0, comma))) return new File([content], name, { type });
  const decoded = atob(content);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  return new File([bytes], name, { type });
}

/**
 * Uploads the picture `data` holds with `upload` and answers the temporary address that stands for it until then.
 * `number` counts the pictures of the paste: a picture without words is told apart by it when it fails.
 */
export function uploadPastedPicture(
  data: string,
  alt: string,
  number: number,
  upload: (file: File) => Promise<string>,
): string {
  const placeholder = draftMediaRef(`pasted-picture-${crypto.randomUUID().slice(0, 13)}.png`);
  const type = /^data:([^;,]*)/i.exec(data)?.[1].toLowerCase() ?? '';
  const extension =
    Object.keys(IMAGE_EXTENSION_MIME).find((known) => IMAGE_EXTENSION_MIME[known] === type) ??
    type.slice(type.indexOf('/') + 1);
  const words = alt.replace(/\s+/g, ' ').trim().slice(0, 60).trimEnd();
  const name = `${words || `Picture ${number}`}.${extension}`;
  const settle = (ref: string | null) => {
    uploadingPictures.delete(placeholder);
    settledPictures.set(placeholder, ref);
    // In the text first: who waits for the upload flushes the text next.
    for (const listener of settledListeners) listener();
    notifyEditorDirtyChanged();
  };
  uploadingPictures.add(placeholder);
  notifyEditorDirtyChanged();
  void pictureFile(data, name, type)
    .then(upload)
    .then(settle, (error: unknown) => {
      const reason = loadFailureMessage(error instanceof Error ? error.message : String(error));
      const detail = reason.includes(name) ? reason : `${name} was not uploaded. ${reason}`;
      window.dispatchEvent(new CustomEvent(TOAST_ERROR, { detail }));
      settle(null);
    });
  return placeholder;
}

interface PictureEdit {
  at: number;
  length: number;
  insert: string;
  /** Where in the text the temporary address starts. */
  address: number;
}

/** The edit that puts one settled picture of `raw` in its place, or takes a failed one out; null when none is left. */
function pictureEdit(raw: string): PictureEdit | null {
  for (const [address, ref] of settledPictures) {
    const at = raw.indexOf(address);
    if (at < 0) continue;
    const image =
      ref === null
        ? new RegExp(`!\\[(?:[^\\]\\\\]|\\\\.)*\\]\\(${address}[^)]*\\)|<img\\b[^>]*${address}[^>]*>`).exec(raw)
        : null;
    if (!image) return { at, length: address.length, insert: ref ?? '', address: at };
    let start = image.index;
    let end = start + image[0].length;
    // A picture that was a paragraph of its own takes one of the two gaps around it along.
    if (/(?:^|\n\n)$/.test(raw.slice(0, start)) && /^(?:\n\n|\n?$)/.test(raw.slice(end))) {
      if (start > 0) start -= 2;
      else if (raw.startsWith('\n\n', end)) end += 2;
    }
    return { at: start, length: end - start, insert: '', address: at };
  }
  return null;
}

/** `raw` with every settled picture in its place and every failed one out. */
export function placedText(raw: string): string {
  let text = raw;
  for (let edit = pictureEdit(text); edit; edit = pictureEdit(text))
    text = text.slice(0, edit.at) + edit.insert + text.slice(edit.at + edit.length);
  return text;
}

type UndoStep = Y.UndoManager['undoStack'][number];

// Sent like this editor's writes and shown like a teammate's change; no undo step of its own (see `joinSteps`).
const PICTURE_ORIGIN = Symbol('pasted-picture');

/** Runs `write`, whose transactions are `PICTURE_ORIGIN`'s, and answers what it changed in `text`, as an undo step. */
function recorded(text: Y.Text, write: () => void): UndoStep | undefined {
  const recorder = new Y.UndoManager(text, { trackedOrigins: new Set([PICTURE_ORIGIN]) });
  write();
  const [change] = recorder.undoStack;
  recorder.destroy();
  return change;
}

/** Makes `change` part of each of `steps`: undone and redone with them. */
function joinSteps(steps: UndoStep[], change: UndoStep | undefined): void {
  if (!change) return;
  for (const step of steps) {
    step.insertions = Y.mergeDeleteSets([step.insertions, change.insertions]);
    step.deletions = Y.mergeDeleteSets([step.deletions, change.deletions]);
  }
}

/**
 * The undo and redo steps that wrote the character at `index`, so each takes it out again. Text an undo or redo put back
 * is new to the doc, and Yjs finds only the first piece of it from the old text once a picture is replaced inside it: a
 * step that wrote the old text is told it wrote the new text too.
 */
function stepsWriting(undo: Y.UndoManager, text: Y.Text, index: number): UndoStep[] {
  const at = Y.createRelativePositionFromTypeIndex(text, index).item;
  if (!at) return [];
  const steps = [...undo.undoStack, ...undo.redoStack];
  const putBack: Y.Item[] = [];
  // oxlint-disable-next-line eslint/no-underscore-dangle -- Yjs gives a type's items, deleted ones too, only from here.
  for (let item = text._start; item !== null; item = item.right) if (item.redone !== null) putBack.push(item);
  for (const step of steps) {
    // Put back more than once, a copy has a copy of its own, anywhere in the text: again until a pass finds none.
    for (let found = true; found; ) {
      found = false;
      for (const { id, length, redone } of putBack) {
        if (!redone || !Y.isDeleted(step.insertions, id) || Y.isDeleted(step.insertions, redone)) continue;
        const copy = Y.createDeleteSet();
        copy.clients.set(redone.client, [{ clock: redone.clock, len: length }]);
        step.insertions = Y.mergeDeleteSets([step.insertions, copy]);
        found = true;
      }
    }
  }
  return steps.filter((step) => Y.isDeleted(step.insertions, at));
}

/**
 * Keeps the settled pictures of the shared `text` in place until the returned stop: when an upload ends, and when a
 * change brings a temporary address back. Each replacement joins the steps of `undo` that wrote its address, so undo of
 * the paste takes the picture out with the text and redo brings back the picture itself.
 */
export function followPastedPictures(text: Y.Text, undo: Y.UndoManager): () => void {
  const { doc } = text;
  if (!doc) throw new Error('followPastedPictures needs a Y.Text inside a Y.Doc');
  // Links are written as a client of their own, so one a delete elsewhere left behind is told apart and taken out: Yjs
  // keeps text inserted where someone deletes meanwhile.
  let writer: EditorReplica | undefined;
  // Since the last look something was deleted, by these steps of this user's, whose editor may not have shown a link
  // there yet: the link goes, and comes back, with what they deleted around it.
  let deleted = false;
  let deletedIn: UndoStep[] = [];
  let queued = false;
  let stopped = false;
  const place = () => {
    queued = false;
    if (stopped) return;
    const links = writer;
    if (links && deleted) {
      const stranded = recorded(text, () => void deleteStranded(links, text, () => true, PICTURE_ORIGIN));
      joinSteps(deletedIn, stranded);
    }
    deleted = false;
    deletedIn = [];
    // Up to date after every look: two deletes, each seen on its own, are no single one around a link.
    if (links) syncEditorReplica(links, text);
    for (let edit = pictureEdit(text.toJSON()); edit; edit = pictureEdit(text.toJSON())) {
      const { at, length, insert } = edit;
      writer ??= createEditorReplica(text);
      const replica = writer;
      const steps = stepsWriting(undo, text, edit.address);
      const before = Y.encodeStateVector(replica.doc);
      replica.doc.transact(() => {
        replica.text.delete(at, length);
        replica.text.insert(at, insert);
      });
      const change = recorded(text, () =>
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(replica.doc, before), PICTURE_ORIGIN),
      );
      joinSteps(steps, change);
    }
  };
  // In a microtask: the change that asks for it ends first, its undo step included, and nobody can type in between.
  const queue = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(place);
  };
  const changed = (transaction: Y.Transaction) => {
    const types: ReadonlyMap<unknown, unknown> = transaction.changed;
    if (settledPictures.size === 0 || transaction.origin === PICTURE_ORIGIN || !types.has(text)) return;
    if (transaction.deleteSet.clients.size > 0) {
      deleted = true;
      if (undo.trackedOrigins.has(transaction.origin) && transaction.origin !== undo)
        deletedIn.push(undo.undoStack[undo.undoStack.length - 1]);
    }
    queue();
  };
  doc.on('afterTransaction', changed);
  const stopSettled = onPictureSettled(queue);
  queue();
  return () => {
    stopped = true;
    doc.off('afterTransaction', changed);
    stopSettled();
    writer?.doc.destroy();
  };
}
