import { defineFragmentComponents } from '@conloca/mdx/render';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import * as Y from 'yjs';
import '../../main.css';
import { markdownLivePlugin } from '../../live/markdown-live-plugin.js';
import { setSiteRender } from '../../site-render.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * Small edits with real keys, after which the caret is where the author goes on, and the text opened again shows what the
 * editor showed. In the local editor and in a co-edited text.
 */

const Callout = ({ children }: { children?: ReactNode }) => (
  <aside style={{ borderLeft: '3px solid', padding: 12 }}>{children}</aside>
);

const queryClient = new QueryClient();
let stored = '';

function Editor({ initial, live }: { initial: string; live: boolean }) {
  const [plugins] = useState(() => {
    stored = initial;
    if (!live) return [];
    const text = new Y.Doc().getText('body');
    text.insert(0, initial);
    text.observe(() => {
      stored = text.toJSON();
    });
    return [markdownLivePlugin({ text, undoScope: [text], onSelectionBlock() {} })];
  });
  const [reopened, setReopened] = useState<string | null>(null);
  return (
    <QueryClientProvider client={queryClient}>
      <div data-editor="edited">
        <CMSMDXEditor
          value={initial}
          onChange={(markdown) => {
            if (!live) stored = markdown;
          }}
          nativeDocument
          extraPlugins={plugins}
        />
      </div>
      <button type="button" onClick={() => setReopened(stored)}>
        Open again
      </button>
      {reopened !== null && (
        <div data-editor="reopened">
          <CMSMDXEditor value={reopened} onChange={() => {}} nativeDocument />
        </div>
      )}
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Editor/ReopenedText',
  component: Editor,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout } }) });
    return () => setSiteRender({});
  },
} satisfies Meta<typeof Editor>;

export default meta;

/** The browser tells the editor of a moved caret with the next frame, and some keys act on the caret it was told of. */
const nextFrame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));

const SHAPE = 'blockquote, ul, ol, strong, em, s, aside';

/** Each piece of text an editor shows, with the lists, quotes and formatting it is in. */
function shownIn(canvasElement: HTMLElement, editor: 'edited' | 'reopened'): string[] {
  const root = canvasElement.querySelector(`[data-editor="${editor}"] .conloca-prose--editor`);
  if (!root) throw new Error(`no ${editor} text`);
  const shown: string[] = [];
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { textContent, parentElement } = texts.currentNode;
    const text = textContent?.replace(/\u200b/g, '').trim();
    if (!text) continue;
    const around: string[] = [];
    for (let at = parentElement?.closest(SHAPE); at && root.contains(at); at = at.parentElement?.closest(SHAPE))
      around.push(at.localName);
    shown.push([...around.toSorted(), text].join(' '));
  }
  return shown;
}

/**
 * Presses `keys` with the word `at` selected, the editor following the caret after each of several, and expects `saved` stored and shown alike by this editor and by one that
 * opens it again.
 */
function edited(
  live: boolean,
  initial: string,
  at: string,
  keys: string | string[],
  saved: string,
): StoryObj<typeof meta> {
  return {
    args: { initial, live },
    play: async ({ canvasElement }) => {
      // The browser runner that sends real keys is not in the static catalog build.
      const { page, userEvent: real } = await import('vitest/browser');
      await real.dblClick(page.getByText(at, { exact: true }));
      await nextFrame();
      for (const some of [keys].flat()) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other.
        await real.keyboard(some);
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other.
        await nextFrame();
      }
      await waitFor(() => expect(stored).toBe(saved));
      const shown = shownIn(canvasElement, 'edited');
      await real.click(page.getByRole('button', { name: 'Open again' }));
      await waitFor(() => expect(shownIn(canvasElement, 'reopened')).toEqual(shown));
    },
  };
}

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
const press = (key: string) => `{${mod}>}${key}{/${mod}}`;
const selectBack = (letters: number) => `{Shift>}${'{ArrowLeft}'.repeat(letters)}{/Shift}`;

const LINE = 'See **bold** and [a link](/a) here.\n';
const QUOTE = '{ArrowLeft}> Now ';
export const LocalQuoteBeforeFormattedLine = edited(false, LINE, 'See', QUOTE, `> Now ${LINE}`);
export const LiveQuoteBeforeFormattedLine = edited(true, LINE, 'See', QUOTE, `> Now ${LINE}`);
export const LocalQuoteBeforePlainLine = edited(false, 'See\n', 'See', QUOTE, '> Now See\n');

// Bold takes in the space after the word, italic does not.
const PAST_ITALIC = [`one ${selectBack(4)}`, press('b'), '{ArrowRight}{ArrowLeft}', selectBack(3), press('i')];
export const LocalBoldPastItalic = edited(false, 'Start\n', 'Start', PAST_ITALIC, '_**one**_&#x20;\n');
export const LiveBoldPastItalic = edited(true, 'Start\n', 'Start', PAST_ITALIC, '_**one**_&#x20;\n');

const NESTED = '* one\n* two\n  * nested\n';
const UNLISTED = ['two', '{Backspace}{Backspace}Later', '* one\n\nLater\n\n* nested\n'] as const;
export const LocalParentItemDeleted = edited(false, NESTED, ...UNLISTED);
export const LiveParentItemDeleted = edited(true, NESTED, ...UNLISTED);

export const LocalNestedItemEmptied = edited(false, NESTED, 'nested', '{Backspace}', '* one\n* two\n\n  *\n');
export const LiveNestedItemEmptied = edited(true, NESTED, 'nested', '{Backspace}', '* one\n* two\n\n  *\n');
export const LocalNestedItemRetyped = edited(false, NESTED, 'nested', '{Backspace}Later', '* one\n* two\n  * Later\n');

const CALLOUT = '<Callout>Inside</Callout>\n';
export const LocalComponentTextCut = edited(
  false,
  CALLOUT,
  'Inside',
  `${press('x')}Later`,
  '<Callout>Later</Callout>\n',
);
export const LiveComponentTextCut = edited(true, CALLOUT, 'Inside', `${press('x')}Later`, '<Callout>Later</Callout>\n');
export const LocalPartOfComponentTextCut = edited(
  false,
  CALLOUT,
  'Inside',
  [`{ArrowRight}${selectBack(2)}`, `${press('x')}!`],
  '<Callout>Insi!</Callout>\n',
);
