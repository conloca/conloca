/* oxlint-disable eslint/no-await-in-loop -- a story does one thing after another, as people do. */
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import type { MDXEditorMethods, RealmPlugin } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { $getRoot, getNearestEditorFromDOMNode, type LexicalCommand, REDO_COMMAND, UNDO_COMMAND } from 'lexical';
import { createRef, type ReactElement, type ReactNode, type RefObject, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import * as Y from 'yjs';
import '../../main.css';
import { isOpenEditorDirty } from '../../editor-flush.js';
import { markdownLivePlugin } from '../../live/markdown-live-plugin.js';
import { setSiteRender } from '../../site-render.js';
import { shouldBlockLeave } from '../dialogs/unsaved-guard.js';
import { Toaster, toast } from '../toast.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * The pictures of a pasted Word article. Word puts each on the clipboard as image data in the markup; the text gets a
 * short temporary address instead, and the picture's own link once it is uploaded. The uploads here answer when a story
 * says so.
 */

const ADDRESS = /\/api\/v1\/assets\/serve\/pasted-picture-[\da-f-]+\.png/g;

interface Upload {
  name: string;
  size: number;
  /** Stores the file; answers the link the server gives it. */
  finish(): string;
  refuse(message: string): void;
  /** The request never reaches the server. */
  drop(): void;
}

let uploads: Upload[] = [];

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.endsWith('/assets/upload')) return Response.json({ assets: [], folders: [] });
  const file = init?.body instanceof FormData ? init.body.get('file') : null;
  if (!(file instanceof File)) throw new Error('an upload without a file');
  const answer = Promise.withResolvers<Response>();
  const ref = `/assets/stored-${uploads.length + 1}.png`;
  uploads.push({
    name: file.name,
    size: file.size,
    finish() {
      answer.resolve(Response.json({ filename: ref.slice(8), originalName: file.name, mimeType: file.type, ref }));
      return ref;
    },
    refuse: (message) => answer.resolve(Response.json({ error: { message } }, { status: 403 })),
    drop: () => answer.reject(new TypeError('Failed to fetch')),
  });
  return answer.promise;
}

async function uploaded(count: number): Promise<Upload[]> {
  await waitFor(() => expect(uploads).toHaveLength(count));
  return uploads;
}

const PEER = Symbol('peer');

interface Writer {
  text: Y.Text;
  /** Their editor, for one who has it here. */
  ref: RefObject<MDXEditorMethods | null> | undefined;
}

let writers: Writer[] = [];
/** Every text a shared doc or a draft held, so none may ever have held image data. */
let seen: string[] = [];
let waiting: (() => void)[] = [];
let online = true;

/** While `run` runs, nobody receives what the others write; then all of it arrives. */
async function apart(run: () => Promise<void> | void): Promise<void> {
  online = false;
  await run();
  online = true;
  for (const send of waiting.splice(0)) send();
}

const SiteCallout = ({ children }: { children?: ReactNode }) => <aside className="site-callout">{children}</aside>;
const queryClient = new QueryClient();

/**
 * `count` people co-editing one text. Only the first has an editor, unless `editors` says more do: a teammate's editor is
 * in a browser of its own, which knows nothing of the pictures this one uploads.
 */
function People({ initial, count = 1, editors = 1 }: { initial: string; count?: number; editors?: number }) {
  const [plugins] = useState(() => {
    const seed = new Y.Doc();
    seed.getText('body').insert(0, initial);
    const docs = Array.from({ length: count }, () => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed), PEER);
      return doc;
    });
    writers = docs.map((doc, index) => ({
      text: doc.getText('body'),
      ref: index < editors ? createRef() : undefined,
    }));
    for (const doc of docs) {
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        seen.push(doc.getText('body').toJSON());
        if (origin === PEER) return;
        const send = () => {
          for (const other of docs) if (other !== doc) Y.applyUpdate(other, update, PEER);
        };
        if (online) send();
        else waiting.push(send);
      });
    }
    return writers
      .slice(0, editors)
      .map(({ text }): RealmPlugin[] => [markdownLivePlugin({ text, undoScope: [text], onSelectionBlock() {} })]);
  });
  return (
    <QueryClientProvider client={queryClient}>
      <Toaster />
      {plugins.map((extraPlugins, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the writers never change.
        <div key={index} data-writer={index} style={{ height: 420 }}>
          <CMSMDXEditor
            ref={writers[index]?.ref}
            value={initial}
            onChange={() => {}}
            fragment
            extraPlugins={extraPlugins}
          />
        </div>
      ))}
    </QueryClientProvider>
  );
}

const editorRef = createRef<MDXEditorMethods>();
const draft = () => editorRef.current?.getMarkdown().trim() ?? '';

/** The editor that saves with Save, whose undo is the editor's own. */
function Alone({ initial }: { initial: string }) {
  return (
    <QueryClientProvider client={queryClient}>
      <Toaster />
      <div data-writer="0" style={{ height: 420 }}>
        <CMSMDXEditor ref={editorRef} value={initial} onChange={(markdown) => seen.push(markdown)} fragment />
      </div>
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Editor/WordPictures',
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    uploads = [];
    writers = [];
    seen = [];
    waiting = [];
    online = true;
    const client = getContentAPIClient();
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(serve, { preconnect: fetch.preconnect }) }));
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout: SiteCallout } }) });
    return () => {
      setContentAPIClient(client);
      setSiteRender({});
      toast.dismiss();
    };
  },
  afterEach: async () => {
    for (const upload of uploads) upload.finish();
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    await expect(seen.filter((text) => /data:/i.test(text))).toHaveLength(0);
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** A PNG of one colour as image data, as Word web puts a small picture on the clipboard. */
function png(color: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 12;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  context.fillStyle = color;
  context.fillRect(0, 0, 24, 12);
  return canvas.toDataURL('image/png');
}

const line = (content: string) =>
  `<div class="OutlineElement"><p class="Paragraph" paraid="1" style="text-align:left"><span class="TextRun"><span>${content}</span></span><span class="EOP" data-ccp-props="{}">&nbsp;</span></p></div>`;
const picture = (alt: string, src = png('blue')) =>
  line(`<span class="WACImageContainer" role="presentation"><img src="${src}" alt="${alt}" class="WACImage"></span>`);

/** The editable text of a writer, or the one inside `selector` in it. */
function editable(canvasElement: HTMLElement, writer = 0, selector = ''): Promise<HTMLElement> {
  return waitFor(() => {
    const found = canvasElement.querySelector<HTMLElement>(
      `[data-writer="${writer}"] ${selector} [contenteditable="true"]`,
    );
    if (!found) throw new Error('the editor is not there yet');
    return found;
  });
}

async function caretAtEnd(root: HTMLElement): Promise<void> {
  await userEvent.click(root);
  getNearestEditorFromDOMNode(root)?.update(() => $getRoot().selectEnd(), { discrete: true });
}

/** Pastes `html` at the end of `root`. */
async function paste(root: HTMLElement, html: string): Promise<void> {
  await caretAtEnd(root);
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/html', html);
  root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}

function command(root: HTMLElement, step: LexicalCommand<void>): void {
  getNearestEditorFromDOMNode(root)?.dispatchCommand(step, undefined);
}

const shared = (writer = 0) => writers[writer]?.text.toJSON().trim() ?? '';
const addresses = (text: string) => text.match(ADDRESS) ?? [];

/** What everybody's text and editor hold in the end. */
async function everyoneHas(markdown: string): Promise<void> {
  for (const [index, { ref }] of writers.entries()) {
    await waitFor(() => expect(shared(index)).toBe(markdown));
    if (ref) await waitFor(() => expect(ref.current?.getMarkdown().trim()).toBe(markdown));
  }
}

function edit(writer: number, change: (text: Y.Text) => void): void {
  const text = writers[writer]?.text;
  if (!text) throw new Error('no such writer');
  text.doc?.transact(() => change(text));
}

/** The teammate deletes the paragraph of a picture. */
function theyRemove(alt: string): void {
  edit(1, (text) => {
    const found = new RegExp(`!\\[${alt}\\]\\([^)]*\\)\n\n`).exec(text.toJSON());
    if (found) text.delete(found.index, found[0].length);
  });
}

const ARTICLE =
  line('Before.') + picture('Blue') + line('Between.') + picture('Red') + picture('Blue') + line('After.');

/** Three pictures, one of them twice, finishing out of order: each lands where Word had it, with its own words. */
export const EachPictureInItsPlace: Story = {
  render: () => <People initial="" count={2} />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement), ARTICLE);
    const [first, second, third] = await uploaded(3);
    await expect(new Set(addresses(shared())).size).toBe(3);
    await expect([first, second, third].map((upload) => upload?.name)).toEqual(['Blue.png', 'Red.png', 'Blue.png']);
    const refs = [third, first, second].map((upload) => upload?.finish());
    const stored = `Before.\n\n![Blue](${refs[1]})\n\nBetween.\n\n![Red](${refs[2]})\n\n![Blue](${refs[0]})\n\nAfter.`;
    await everyoneHas(stored);
    await waitFor(() => expect(canvasElement.querySelectorAll('[contenteditable] img')).toHaveLength(3));
  },
};

/** One picture among text, in the editor that saves with Save. */
export const OnePictureSaved: Story = {
  render: () => <Alone initial="" />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement), line('Before.') + picture('Blue') + line('After.'));
    const [upload] = await uploaded(1);
    await expect(addresses(draft())).toHaveLength(1);
    const ref = upload?.finish();
    await waitFor(() => expect(draft()).toBe(`Before.\n\n![Blue](${ref})\n\nAfter.`));
    await expect(seen.at(-1)?.trim()).toBe(draft());
  },
};

/** The description Word writes itself has an empty line in it: the picture keeps the words, on one line. */
function describedByWord(open: (initial: string) => ReactElement, stored: () => string): Story {
  return {
    render: () => open(''),
    play: async ({ canvasElement, mount }) => {
      await mount();
      const described = picture('A blue box&#10;&#10;AI-generated content may be incorrect.');
      await paste(await editable(canvasElement), line('Before.') + described + line('After.'));
      const [upload] = await uploaded(1);
      const words = 'A blue box AI-generated content may be incorrect.';
      const text = `Before.\n\n![${words}](${upload?.finish()})\n\nAfter.`;
      const onePicture = async () => {
        await waitFor(() => expect(stored()).toBe(text));
        await waitFor(() => expect(canvasElement.querySelectorAll('[contenteditable] img')).toHaveLength(1));
        await expect(canvasElement.querySelector('[contenteditable] img')).toHaveAttribute('alt', words);
      };
      await onePicture();
      await mount(<div key="reopened">{open(stored())}</div>);
      await onePicture();
    },
  };
}

export const DescribedByWord = describedByWord(
  (initial) => <People initial={initial} />,
  () => shared(),
);
export const DescribedByWordSaved = describedByWord((initial) => <Alone initial={initial} />, draft);

/** The words drawn over the picture `alt` in place of a picture, and how large it is; null while no image is there. */
function placeholder(canvasElement: HTMLElement, alt: string): { words: string; width: number; height: number } | null {
  const image = canvasElement.querySelector(`img[alt="${alt}"]`);
  const box = image?.closest('[data-editor-block-type="image"]');
  if (!image || !box) return null;
  const { width, height } = image.getBoundingClientRect();
  return { words: getComputedStyle(box, '::after').content, width, height };
}

/** While the picture uploads a placeholder says so in its place, then the picture itself shows. */
export const PlaceholderWhileUploading: Story = {
  render: () => <People initial="" />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement), line('Before.') + picture('Blue'));
    await uploaded(1);
    const shown = () => placeholder(canvasElement, 'Blue');
    await waitFor(() => expect(shown()).toEqual({ words: '"Uploading picture…"', width: 320, height: 120 }));
    uploads[0]?.finish();
    // The link leads nowhere here, so the editor shows its sign for a broken image.
    await waitFor(() => expect(shown()?.words).toBe('none'));
  },
};

/** Each failure takes its picture out, keeps the text and names the picture; the others still arrive. */
export const FailedPicturesNamed: Story = {
  render: () => <People initial="" count={2} />,
  play: async ({ canvasElement }) => {
    // Over the 25 MB the upload takes, of a type sent as it is.
    const tooLarge = `data:image/gif;base64,${'R0lG'.repeat((26 * 1024 * 1024) / 3)}`;
    await paste(
      await editable(canvasElement),
      line('Before.') + picture('Huge', tooLarge) + picture('Refused') + picture('') + picture('Good') + line('After.'),
    );
    // The one over the limit is refused before anything is sent.
    const [refused, offline, good] = await uploaded(3);
    await expect(offline?.name).toBe('Picture 3.png');
    refused?.refuse('You cannot add images to this site.');
    offline?.drop();
    const ref = good?.finish();
    await everyoneHas(`Before.\n\n![Good](${ref})\n\nAfter.`);
    const page = within(document.body);
    await page.findByText(/^Huge\.gif is 26 MB, over the 25 MB limit/);
    await page.findByText('Refused.png was not uploaded. You cannot add images to this site.');
    await page.findByText(/^Picture 3\.png was not uploaded\. The server didn't answer\./);
  },
};

/** A photo of over 8 MB goes up shrunk, as a normal insert sends it. */
export const LargePhoto: Story = {
  render: () => <People initial="" />,
  play: async ({ canvasElement }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 1000;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas');
    const noise = context.createImageData(3000, 1000);
    for (let at = 0; at < noise.data.length; at += 65_536) crypto.getRandomValues(noise.data.subarray(at, at + 65_536));
    for (let at = 3; at < noise.data.length; at += 4) noise.data[at] = 255;
    context.putImageData(noise, 0, 0);
    const photo = canvas.toDataURL('image/png');
    await expect(photo.length * 0.75).toBeGreaterThan(8 * 1024 * 1024);
    await paste(await editable(canvasElement), line('Before.') + picture('Photo', photo) + line('After.'));
    await expect(shared()).toHaveLength(`Before.\n\n![Photo](${addresses(shared())[0]})\n\nAfter.`.length);
    await waitFor(() => expect(uploads).toHaveLength(1), { timeout: 10_000 });
    await expect(uploads[0]?.size).toBeLessThan(photo.length * 0.75);
    const ref = uploads[0]?.finish();
    await everyoneHas(`Before.\n\n![Photo](${ref})\n\nAfter.`);
  },
};

/** A teammate types beside the placeholder, moves it, and types beside it unseen: every edit and the picture stay. */
export const TeammateEditsAroundPlaceholder: Story = {
  render: () => <People initial="First." count={2} />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement), line('Pasted.') + picture('Blue') + line('After.'));
    const [upload] = await uploaded(1);
    const image = `![Blue](${addresses(shared())[0]})`;
    edit(1, (text) => text.insert(text.toJSON().indexOf(image) + image.length, ' caption'));
    await waitFor(() => expect(shared()).toContain(`${image} caption`));
    // Moved to the front.
    edit(1, (text) => {
      text.delete(text.toJSON().indexOf(image), image.length + 1);
      text.insert(0, `${image}\n\n`);
    });
    let ref: string | undefined;
    await apart(async () => {
      ref = upload?.finish();
      await waitFor(() => expect(shared()).toContain(String(ref)));
      edit(1, (text) => text.insert(text.toJSON().indexOf('First.'), 'Hey. '));
    });
    await everyoneHas(`![Blue](${ref})\n\nHey. First.Pasted.\n\ncaption\n\nAfter.`);
  },
};

/** A teammate moves the picture before hearing that it arrived: it is where they moved it, once. */
export const TeammateMovesUnseen: Story = {
  render: () => <People initial="" count={2} />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement), line('One.') + picture('Blue') + line('Two.'));
    const [upload] = await uploaded(1);
    const image = `![Blue](${addresses(shared())[0]})\n\n`;
    let ref: string | undefined;
    await apart(async () => {
      ref = upload?.finish();
      await waitFor(() => expect(shared()).toContain(String(ref)));
      edit(1, (text) => {
        text.delete(text.toJSON().indexOf(image), image.length);
        text.insert(0, image);
      });
    });
    await everyoneHas(`![Blue](${ref})\n\nOne.\n\nTwo.`);
  },
};

/** A teammate deletes the picture's paragraph, before the upload ends or without hearing that it did: it stays gone. */
export const TeammateDeletes: Story = {
  render: () => <People initial="" count={2} />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement), line('One.') + picture('Blue') + picture('Red') + line('Two.'));
    const [blue, red] = await uploaded(2);
    theyRemove('Blue');
    blue?.finish();
    await apart(async () => {
      const ref = red.finish();
      await waitFor(() => expect(shared()).toContain(ref));
      theyRemove('Red');
    });
    await everyoneHas('One.\n\nTwo.');
  },
};

/** Co-editing: one undo takes the whole paste back, before the upload ends and after, and redo brings the picture. */
export const UndoInCoEditing: Story = {
  render: () => <People initial="First." count={2} />,
  play: async ({ canvasElement }) => {
    const root = await editable(canvasElement);
    await caretAtEnd(root);
    await userEvent.keyboard('{Enter}');
    await paste(root, line('Pasted.') + picture('Blue') + line('After.'));
    const [upload] = await uploaded(1);
    command(root, UNDO_COMMAND);
    await everyoneHas('First.');
    // It ends with nowhere to go; redo brings the paste back with the picture itself.
    const ref = upload?.finish();
    command(root, REDO_COMMAND);
    const stored = `First.\n\nPasted.\n\n![Blue](${ref})\n\nAfter.`;
    await everyoneHas(stored);
    command(root, UNDO_COMMAND);
    await everyoneHas('First.');
    command(root, REDO_COMMAND);
    await everyoneHas(stored);
  },
};

/** Co-editing: a picture that arrives after more typing goes with its paste, and the typing keeps its own undo step. */
export const UndoAfterTypingOn: Story = {
  render: () => <People initial="" />,
  play: async ({ canvasElement }) => {
    const root = await editable(canvasElement);
    await paste(root, line('Pasted.') + picture('Blue') + line('After.'));
    const [upload] = await uploaded(1);
    // Past the time within which typing joins the step before it.
    const typingApart = Promise.withResolvers<void>();
    setTimeout(() => typingApart.resolve(), 600);
    await typingApart.promise;
    await caretAtEnd(root);
    await userEvent.keyboard('!');
    await waitFor(() => expect(shared()).toContain('After.!'));
    command(root, UNDO_COMMAND);
    await waitFor(() => expect(shared()).not.toContain('!\n'));
    const ref = upload?.finish();
    await everyoneHas(`Pasted.\n\n![Blue](${ref})\n\nAfter.`);
    command(root, REDO_COMMAND);
    await everyoneHas(`Pasted.\n\n![Blue](${ref})\n\nAfter.!`);
    command(root, UNDO_COMMAND);
    command(root, UNDO_COMMAND);
    await everyoneHas('');
  },
};

/** The editor's own history: the same steps, and typing after the paste stays a step of its own. */
export const UndoSaved: Story = {
  render: () => <Alone initial="First." />,
  play: async ({ canvasElement }) => {
    const root = await editable(canvasElement);
    await caretAtEnd(root);
    await userEvent.keyboard('{Enter}');
    await paste(root, line('Pasted.') + picture('Blue') + picture('Red') + line('After.'));
    const [blue, red] = await uploaded(2);
    const blueRef = blue.finish();
    await waitFor(() => expect(draft()).toContain(blueRef));
    command(root, UNDO_COMMAND);
    await waitFor(() => expect(draft()).toBe('First.'));
    const redRef = red?.finish();
    command(root, REDO_COMMAND);
    const stored = `First.\n\nPasted.\n\n![Blue](${blueRef})\n\n![Red](${redRef})\n\nAfter.`;
    await waitFor(() => expect(draft()).toBe(stored));
    await caretAtEnd(root);
    await userEvent.keyboard('!');
    await waitFor(() => expect(draft()).toBe(`${stored}!`));
    command(root, UNDO_COMMAND);
    await waitFor(() => expect(draft()).toBe(stored));
    command(root, UNDO_COMMAND);
    await waitFor(() => expect(draft()).toBe('First.'));
  },
};

/** Two people paste pictures at the same moment: each keeps their own. */
export const TwoPeoplePaste: Story = {
  render: () => <People initial={'One.\n\nTwo.'} count={2} editors={2} />,
  play: async ({ canvasElement }) => {
    await apart(async () => {
      await paste(await editable(canvasElement, 0), picture('Blue'));
      await paste(await editable(canvasElement, 1), picture('Red'));
      await uploaded(2);
    });
    const refs = uploads.map((upload) => upload.finish());
    await waitFor(() => expect(addresses(shared())).toEqual([]));
    await expect(shared()).toBe(shared(1));
    await expect(shared()).toContain(`![Blue](${refs[0]})`);
    await expect(shared()).toContain(`![Red](${refs[1]})`);
    await expect(shared().match(/\/assets\//g)).toHaveLength(2);
  },
};

const CALLOUT = '<Callout>\n\nInside.\n\n</Callout>\n\nOutside.';

/** Pasted in a component's body, co-editing. */
export const InsideComponent: Story = {
  render: () => <People initial={CALLOUT} count={2} />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement, 0, '.site-callout'), picture('Blue') + picture('Lost'));
    const [upload, lost] = await uploaded(2);
    await expect(addresses(shared())).toHaveLength(2);
    lost?.refuse('No.');
    const ref = upload?.finish();
    await waitFor(() => expect(addresses(shared())).toEqual([]));
    for (const writer of [0, 1]) {
      await expect(shared(writer)).toMatch(new RegExp(`<Callout>[^<]*!\\[Blue\\]\\(${ref}\\)\\s*</Callout>`));
      await expect(shared(writer)).not.toContain('Lost');
    }
  },
};

/** Pasted in a component's body, saving with Save: one undo in the body takes it back. */
export const InsideComponentSaved: Story = {
  render: () => <Alone initial={CALLOUT} />,
  play: async ({ canvasElement }) => {
    const body = await editable(canvasElement, 0, '.site-callout');
    await paste(body, picture('Blue') + picture('Lost'));
    const [upload, lost] = await uploaded(2);
    // Typing outside meanwhile, in the document around the body.
    await caretAtEnd(await editable(canvasElement));
    await userEvent.keyboard('?');
    await waitFor(() => expect(draft()).toContain('Outside.?'));
    lost?.refuse('No.');
    const ref = upload?.finish();
    const stored = new RegExp(`^<Callout>[^<]*!\\[Blue\\]\\(${ref}\\)\\s*</Callout>\n\nOutside\\.\\??$`);
    await waitFor(() => expect(draft()).toMatch(stored));
    await expect(draft()).not.toContain('Lost');
    command(await editable(canvasElement), UNDO_COMMAND);
    await waitFor(() => expect(draft()).not.toContain('?'));
    await waitFor(() => expect(draft()).toMatch(stored));
  },
};

/** Pasted in a table cell, saving with Save. */
export const InsideTableCellSaved: Story = {
  render: () => <Alone initial={'| a | b |\n| - | - |\n| c | d |'} />,
  play: async ({ canvasElement }) => {
    await paste(await editable(canvasElement, 0, 'td:not([data-tool-cell])'), picture('Blue'));
    const [upload] = await uploaded(1);
    const ref = upload?.finish();
    await waitFor(() => expect(draft()).toContain(`![Blue](${ref})`));
    await expect(addresses(draft())).toEqual([]);
  },
};

/** Leaving asks while a picture uploads, in the frame's own guard and in what its host asks. */
export const LeavingAsksWhileUploading: Story = {
  render: () => <People initial="" />,
  play: async ({ canvasElement }) => {
    await expect(shouldBlockLeave(null, false, true)).toBe(false);
    await paste(await editable(canvasElement), line('Text.') + picture('Blue'));
    const [upload] = await uploaded(1);
    await expect(shouldBlockLeave(null, false, true)).toBe(true);
    await expect(isOpenEditorDirty()).toBe(true);
    upload?.finish();
    await waitFor(() => expect(shouldBlockLeave(null, false, true)).toBe(false));
    await expect(isOpenEditorDirty()).toBe(false);
  },
};

const LEFT = '/api/v1/assets/serve/pasted-picture-0b9f3c1e-77aa.png';

/** An article left with a placeholder by a crash opens as it is; the placeholder says so and is deleted like a picture. */
export const LeftOverPlaceholder: Story = {
  render: () => <People initial={`One.\n\n![Blue](${LEFT})\n\nTwo.`} />,
  play: async ({ canvasElement }) => {
    const root = await editable(canvasElement);
    await waitFor(() =>
      expect(placeholder(root, 'Blue')).toEqual({ words: '"Picture not uploaded yet"', width: 320, height: 120 }),
    );
    await expect(shared()).toContain(LEFT);
    await userEvent.click(within(root).getByRole('button', { name: /delete image/i, hidden: true }));
    await waitFor(() => expect(shared()).not.toContain(LEFT));
    await expect(shared().split(/\n+/)).toEqual(['One.', 'Two.']);
  },
};

/** Copied inside the editor, a picture an older article keeps as image data is uploaded too, in a component as well. */
export const CopiedInsideTheEditor: Story = {
  render: () => <Alone initial="First." />,
  play: async ({ canvasElement }) => {
    const root = await editable(canvasElement);
    await caretAtEnd(root);
    const image = { type: 'image', version: 1, src: png('blue'), altText: 'Blue', title: '', rest: [] };
    const body = { type: 'image', url: png('red'), alt: 'Red' };
    const callout = {
      type: 'jsx',
      version: 1,
      mdastNode: {
        type: 'mdxJsxFlowElement',
        name: 'Callout',
        attributes: [],
        children: [{ type: 'paragraph', children: [body] }],
      },
    };
    const paragraph = { type: 'paragraph', version: 1, children: [image], direction: null, format: '', indent: 0 };
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      'application/x-lexical-editor',
      JSON.stringify({ namespace: 'NestedEditor', nodes: [paragraph, callout] }),
    );
    root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    const refs = (await uploaded(2)).map((upload) => upload.finish());
    await waitFor(() => expect(addresses(draft())).toEqual([]));
    for (const ref of refs) await expect(draft()).toContain(ref);
  },
};

/** What is no image data is pasted as before: a picture by its web address, and a lone picture file. */
export const OtherPastesAsBefore: Story = {
  render: () => <People initial="" />,
  play: async ({ canvasElement }) => {
    const root = await editable(canvasElement);
    await paste(root, '<p>Text.</p><p><img src="https://example.com/a.png" alt="Web"></p>');
    await waitFor(() => expect(shared()).toBe('Text.\n\n![Web](https://example.com/a.png)'));
    await expect(uploads).toHaveLength(0);
    const file = new File([await (await fetch(png('green'))).blob()], 'shot.png', { type: 'image/png' });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(file);
    root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    const [upload] = await uploaded(1);
    await expect(upload?.name).toBe('shot.png');
    await expect(shared()).toBe('Text.\n\n![Web](https://example.com/a.png)');
    const ref = upload?.finish();
    await waitFor(() => expect(shared()).toContain(`![](${ref})`));
  },
};
