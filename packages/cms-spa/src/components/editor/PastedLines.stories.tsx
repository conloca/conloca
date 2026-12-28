import { defineFragmentComponents } from '@conloca/mdx/render';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import * as Y from 'yjs';
import '../../main.css';
import { markdownLivePlugin } from '../../live/markdown-live-plugin.js';
import { setSiteRender } from '../../site-render.js';
import { Toaster, toast } from '../toast.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * Several lines pasted into a table cell or a component of a co-edited text, with the browser's own copy and paste: the
 * second writer gets every line, and one undo takes them back.
 */

const Callout = ({ children }: { children?: ReactNode }) => (
  <aside style={{ borderLeft: '3px solid', padding: 12 }}>{children}</aside>
);

const INITIAL = `| Head  |
| ----- |
| Start |

<Callout>One line</Callout>

<Callout>

Blocks

</Callout>
`;

/** Marks what came from the other writer, which is not sent back. */
const PEER = Symbol('peer');
const queryClient = new QueryClient();
let texts: Y.Text[] = [];

/** Two writers, each with an editor and a copy of the text of their own. */
function TwoWriters() {
  const [plugins] = useState(() => {
    const seed = new Y.Doc();
    seed.getText('body').insert(0, INITIAL);
    const docs = [new Y.Doc(), new Y.Doc()];
    for (const doc of docs) {
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed), PEER);
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== PEER) for (const other of docs) if (other !== doc) Y.applyUpdate(other, update, PEER);
      });
    }
    texts = docs.map((doc) => doc.getText('body'));
    return texts.map((text) => [markdownLivePlugin({ text, undoScope: [text], onSelectionBlock() {} })]);
  });
  return (
    <QueryClientProvider client={queryClient}>
      <Toaster />
      {plugins.map((extraPlugins, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the writers never change.
        <div key={index} data-writer={index} style={{ height: 440 }}>
          <CMSMDXEditor value={INITIAL} onChange={() => {}} fragment extraPlugins={extraPlugins} />
        </div>
      ))}
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Editor/PastedLines',
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout } }) });
    return () => {
      setSiteRender({});
      toast.dismiss();
    };
  },
  render: () => <TwoWriters />,
} satisfies Meta;

export default meta;

const LINES = ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco'];
const PLACES = {
  cell: { shows: 'Start', stored: LINES.join('<br />') },
  oneLine: { shows: 'One line', stored: LINES.join('\\\n') },
  body: { shows: 'Blocks', stored: LINES.join('\n\n') },
};

/** The field of `writer` that starts with `text`, and what it shows, line by line. */
function fieldOf(canvasElement: HTMLElement, writer: number, text: string): HTMLElement {
  const fields = canvasElement.querySelectorAll<HTMLElement>(
    `[data-writer="${writer}"] :is(td, aside) [contenteditable="true"]`,
  );
  const field = [...fields].find((candidate) => candidate.innerText.startsWith(text));
  if (!field) throw new Error(`writer ${writer} has no field with ${text}`);
  return field;
}
const linesOf = (field: HTMLElement) => field.innerText.split('\n').filter((line) => line.trim());

function pasted(place: keyof typeof PLACES, data: Record<string, string>): StoryObj<typeof meta> {
  const { shows, stored } = PLACES[place];
  return {
    play: async ({ canvasElement }) => {
      const { userEvent: real } = await import('vitest/browser');
      const field = await waitFor(() => fieldOf(canvasElement, 0, shows));
      await waitFor(() => fieldOf(canvasElement, 1, shows));
      await real.click(field);
      await real.keyboard('{End}');
      document.addEventListener(
        'copy',
        (event) => {
          event.preventDefault();
          for (const [type, content] of Object.entries(data)) event.clipboardData?.setData(type, content);
        },
        { once: true },
      );
      await real.copy();
      await real.paste();

      const bothShow = (lines: string[]) =>
        waitFor(() =>
          expect([0, 1].map((writer) => linesOf(fieldOf(canvasElement, writer, shows)))).toEqual([lines, lines]),
        );
      const [first, ...rest] = LINES;
      await bothShow([`${shows}${first}`, ...rest]);
      await expect(texts[1]?.toJSON()).toContain(`${shows}${stored}`);

      const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
      await real.keyboard(`{${mod}>}z{/${mod}}`);
      await waitFor(() => expect(texts.map((text) => text.toJSON())).toEqual([INITIAL, INITIAL]));
      await bothShow([shows]);
    },
  };
}

const PLAIN = { 'text/plain': LINES.join('\n') };
const HTML = { 'text/html': LINES.map((line) => `<p>${line}</p>`).join('') };

export const PlainTextInCell = pasted('cell', PLAIN);
export const HtmlInCell = pasted('cell', HTML);
export const PlainTextInOneLineComponent = pasted('oneLine', PLAIN);
export const HtmlInOneLineComponent = pasted('oneLine', HTML);
export const PlainTextInComponent = pasted('body', PLAIN);
export const HtmlInComponent = pasted('body', HTML);
