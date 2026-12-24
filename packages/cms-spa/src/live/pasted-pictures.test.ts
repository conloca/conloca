/* oxlint-disable eslint/no-await-in-loop -- each step follows the one before: their order is what is tested. */
import { afterEach, describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import * as Y from 'yjs';
import { isOpenEditorDirty } from '../editor-flush.js';
import { LOCAL_ORIGIN } from './doc-channel.js';
import { createEditorReplica, writeEditorEdit } from './markdown-binding.js';
import { followPastedPictures, holdsUnfinishedPicture, placedText, uploadPastedPicture } from './pasted-pictures.js';
import { createLocalUndo } from './undo.js';

const PEER = Symbol('peer');
const DATA = 'data:image/png;base64,iVBORw0KGgo=';

/** Ends once every promise callback queued by now, and by those, has run: an upload's end, and the text following it. */
const workDone = () => Bun.sleep(0);

interface Upload {
  address: string;
  file?: File;
  /** Ends the upload, with its link or without one, and lets what follows run. */
  end: (ref: string | null) => Promise<void>;
}

const running: Upload[] = [];

function upload(alt: string, data = DATA): Upload {
  const answer = Promise.withResolvers<string>();
  // Data that cannot be read never gets as far as waiting for it.
  answer.promise.catch(() => {});
  const started: Upload = {
    address: uploadPastedPicture(data, alt, 1, (file) => {
      started.file = file;
      return answer.promise;
    }),
    end: async (ref) => {
      if (ref === null) answer.reject(new Error('No.'));
      else answer.resolve(ref);
      await workDone();
    },
  };
  running.push(started);
  return started;
}

afterEach(async () => {
  for (const { end } of running.splice(0)) await end(null);
});

/** This user's text, its undo and the pictures kept in place in it, and a teammate's copy. */
function shared(initial: string) {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const text = doc.getText('body');
  text.insert(0, initial);
  const peer = new Y.Doc();
  peer.clientID = 2;
  const theirs = peer.getText('body');
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc), PEER);
  const undo = createLocalUndo(text);
  const stop = followPastedPictures(text, undo);
  return {
    text,
    theirs,
    undo,
    stop,
    /** One edit of this user's, an undo step of its own. */
    edit: async (change: (body: Y.Text) => void) => {
      undo.stopCapturing();
      doc.transact(() => change(text), LOCAL_ORIGIN);
      await workDone();
    },
    sync: async () => {
      const [mine, other] = [Y.encodeStateAsUpdate(doc), Y.encodeStateAsUpdate(peer)];
      Y.applyUpdate(peer, mine, PEER);
      Y.applyUpdate(doc, other, PEER);
      await workDone();
    },
  };
}

const paragraphOf = (body: Y.Text, which: number) =>
  new RegExp(`T${which}\\.\\n\\n(?:!\\[${which}\\]\\([^)]*\\)\\n\\n)?`).exec(body.toJSON());

/** Deletes the paragraph pasted as the `which`th, and its picture; answers what it was. */
function removeParagraph(body: Y.Text, which: number): string | undefined {
  const found = paragraphOf(body, which);
  if (found) body.delete(found.index, found[0].length);
  return found?.[0];
}

describe('uploadPastedPicture', () => {
  it('sends the bytes under the picture’s words, and counts as unsaved work until it ends', async () => {
    const { address, end, file } = await (async () => {
      const started = upload('A  long\n\ndescription');
      await workDone();
      return { ...started, file: started.file };
    })();
    expect(holdsUnfinishedPicture(`![](${address})`)).toBe(true);
    expect(address.length).toBeLessThan(70);
    expect(file?.name).toBe('A long description.png');
    expect(file?.type).toBe('image/png');
    expect([...new Uint8Array((await file?.arrayBuffer()) ?? [])].slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(isOpenEditorDirty()).toBe(true);
    await end('/assets/a.png');
    expect(isOpenEditorDirty()).toBe(false);
  });

  it('reads image data that is percent-encoded text', async () => {
    const started = upload('', 'data:image/jpeg,a%20%22b%22%2F%3E');
    await workDone();
    expect(started.file?.name).toBe('Picture 1.jpg');
    expect(await started.file?.text()).toBe('a "b"/>');
  });

  it('ends as failed for data that cannot be read', async () => {
    const { address } = upload('Broken', 'data:image/png;base64,*');
    await workDone();
    expect(placedText(`a ![Broken](${address}) b`)).toBe('a  b');
  });
});

describe('placedText', () => {
  it('takes a failed picture out whatever its words, with the gap of its own paragraph, and nothing else', async () => {
    const { address, end } = upload('x');
    await end(null);
    const words = String.raw`a \] (b) \\`;
    expect(placedText(`One.\n\n![${words}](${address} "Title")\n\n![Other](/o.png)`)).toBe('One.\n\n![Other](/o.png)');
    expect(placedText(`![${words}](${address})\n\nTwo.`)).toBe('Two.');
    expect(placedText(`![Other](/o.png) ![x](${address}) text`)).toBe('![Other](/o.png)  text');
    expect(placedText(`a <img alt="x" width="3" src="${address}" /> b`)).toBe('a  b');
  });
});

describe('followPastedPictures', () => {
  it('gives a cut picture its link in each step that has it: undo of the cut, redo, and undo of the paste', async () => {
    const { text, undo, edit, stop } = shared('First.\n');
    const { address, end } = upload('p');
    await edit((body) => body.insert(body.length, `\n![p](${address})\n`));
    await edit((body) => body.delete(7, body.length - 7));
    await end('/assets/p.png');
    undo.undo();
    await workDone();
    const pasted = 'First.\n\n![p](/assets/p.png)\n';
    expect(text.toJSON()).toBe(pasted);
    undo.redo();
    await workDone();
    expect(text.toJSON()).toBe('First.\n');
    undo.undo();
    undo.undo();
    await workDone();
    expect(text.toJSON()).toBe('First.\n');
    undo.redo();
    await workDone();
    expect(text.toJSON()).toBe(pasted);
    stop();
  });

  it('keeps what this user can redo when an upload ends', async () => {
    const { text, undo, edit, stop } = shared('');
    const { address, end } = upload('p');
    await edit((body) => body.insert(0, `![p](${address})`));
    await edit((body) => body.insert(body.length, ' more'));
    undo.undo();
    await end('/assets/p.png');
    undo.redo();
    await workDone();
    expect(text.toJSON()).toBe('![p](/assets/p.png) more');
    stop();
  });

  it('takes a link along when this user deletes its paragraph before the editor showed it, and back with undo', async () => {
    const { text, undo, edit, stop } = shared('');
    const { address, end } = upload('p');
    const shown = `One.\n\n![p](${address})\n\nTwo.`;
    await edit((body) => body.insert(0, shown));
    const replica = createEditorReplica(text);
    await end('/assets/p.png');
    undo.stopCapturing();
    writeEditorEdit(replica, text, shown, 'One.\n\nTwo.', LOCAL_ORIGIN);
    await workDone();
    expect(text.toJSON()).toBe('One.\n\nTwo.');
    undo.undo();
    await workDone();
    expect(text.toJSON()).toBe('One.\n\n![p](/assets/p.png)\n\nTwo.');
    stop();
  });

  it('keeps a link this user leaves when they delete the text before it, then the text after it', async () => {
    const { text, edit, stop } = shared('');
    const { address, end } = upload('p');
    await edit((body) => body.insert(0, `One.\n\n![p](${address})\n\nTwo.`));
    await end('/assets/p.png');
    await edit((body) => body.delete(body.toJSON().indexOf('![p]('), '![p]('.length));
    await edit((body) => body.delete(body.toJSON().indexOf(')'), 1));
    expect(text.toJSON()).toBe('One.\n\n/assets/p.png\n\nTwo.');
    stop();
  });

  it('puts a picture in place in a text opened after its upload ended', async () => {
    const { address, end } = upload('p');
    await end('/assets/p.png');
    const { text, stop } = shared(`![p](${address})`);
    await workDone();
    expect(text.toJSON()).toBe('![p](/assets/p.png)');
    stop();
  });

  // Two people edit, undo and exchange changes in every order, while uploads end whenever they do. The result must be
  // the one of the same schedule had each picture had its link, or not been there, from the start.
  it('ends as if every picture had been there from the start, whatever the order', async () => {
    const step = fc.oneof(
      fc.record({ kind: fc.constant('paste' as const) }),
      fc.record({ kind: fc.constantFrom('type' as const, 'undo' as const, 'redo' as const, 'sync' as const) }),
      fc.record({
        kind: fc.constantFrom('end' as const, 'cut' as const, 'theyDelete' as const, 'theyMove' as const),
        which: fc.nat({ max: 3 }),
      }),
      fc.record({ kind: fc.constant('theyType' as const), which: fc.nat({ max: 3 }) }),
    );
    type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

    async function run(steps: Step[], fails: boolean[], late: boolean): Promise<string[]> {
      const { text, theirs, undo, edit, sync, stop } = shared('Start.\n\n');
      const uploads: Upload[] = [];
      const ended = new Set<number>();
      const end = async (which: number) => {
        if (!late || which >= uploads.length || ended.has(which)) return;
        ended.add(which);
        await uploads[which]?.end(fails[which] ? null : `/assets/${which}.png`);
      };
      let pasted = 0;
      let unseen = false;
      for (const action of steps) {
        switch (action.kind) {
          case 'paste': {
            if (pasted > 3) break;
            const which = pasted++;
            if (late) uploads.push(upload(String(which)));
            const src = late ? uploads[which]?.address : `/assets/${which}.png`;
            const picture = !late && fails[which] ? '' : `![${which}](${src})\n\n`;
            await edit((body) => body.insert(body.length, `T${which}.\n\n${picture}`));
            break;
          }
          case 'type':
            await edit((body) => body.insert(body.toJSON().indexOf('art.'), 'x'));
            break;
          case 'undo':
          case 'redo':
            // Yjs may put a key typed at the edge of text, unseen, between the pieces an undo puts back: any text of
            // several edits has that, so a picture is no exception, and this user sees the key first.
            if (unseen) await sync();
            unseen = false;
            undo[action.kind]();
            await workDone();
            break;
          case 'sync':
            await sync();
            unseen = false;
            break;
          case 'end':
            await end(action.which);
            break;
          case 'cut':
            await edit((body) => void removeParagraph(body, action.which));
            break;
          case 'theyDelete':
            theirs.doc?.transact(() => void removeParagraph(theirs, action.which));
            break;
          case 'theyMove':
            theirs.doc?.transact(() => {
              const moved = removeParagraph(theirs, action.which);
              if (moved) theirs.insert(0, moved);
            });
            break;
          case 'theyType': {
            const found = paragraphOf(theirs, action.which);
            if (found) theirs.insert(found.index, 'y');
            unseen = true;
            break;
          }
        }
      }
      for (const which of uploads.keys()) await end(which);
      for (let round = 0; round < 3; round++) await sync();
      expect(theirs.toJSON()).toBe(text.toJSON());
      stop();
      return text
        .toJSON()
        .split(/\n+/)
        .filter((block) => block !== '');
    }

    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 4, maxLength: 18 }),
        fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
        async (steps, fails) => {
          expect(await run(steps, fails, true)).toEqual(await run(steps, fails, false));
        },
      ),
      { seed: 20_261_223, numRuns: 200 },
    );
  }, 60_000);
});
