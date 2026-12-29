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
 * Leaving a table with real keys: after Enter in the last row or Tab in the last cell what is typed next is in the text
 * below the table, after Shift+Enter or Shift+Tab at its start in the text above it, whatever is there, and undo takes it
 * back. In the local editor and in a co-edited text.
 */

const Callout = ({ children }: { children?: ReactNode }) => (
  <aside style={{ borderLeft: '3px solid', padding: 12 }}>{children}</aside>
);

const queryClient = new QueryClient();
let stored = '';

function Editor({
  initial,
  live,
  nativeDocument = false,
}: {
  initial: string;
  live: boolean;
  nativeDocument?: boolean;
}) {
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
  return (
    <QueryClientProvider client={queryClient}>
      <CMSMDXEditor
        value={initial}
        onChange={(markdown) => {
          if (!live) stored = markdown;
        }}
        fragment={!nativeDocument}
        nativeDocument={nativeDocument}
        extraPlugins={plugins}
      />
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Editor/TableEnter',
  component: Editor,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout } }) });
    return () => setSiteRender({});
  },
} satisfies Meta<typeof Editor>;

export default meta;

const HEADER = '| Head |\n| ---- |\n';
const TABLE = `${HEADER}| Last |\n`;
const CALLOUT = '<Callout>\n\nInside\n\n</Callout>\n';

/** Presses `keys` in the cell that shows `cell`, types on at once, and expects `typed` stored; undo gives `initial`. */
function typedAfter(
  keys: string,
  live: boolean,
  initial: string,
  typed: string,
  { cell = 'Last', undos = 1, nativeDocument = false } = {},
): StoryObj<typeof meta> {
  return {
    args: { initial, live, nativeDocument },
    play: async ({ canvasElement }) => {
      // The browser runner that sends real keys is not in the static catalog build.
      const { page, userEvent: real } = await import('vitest/browser');
      await real.click(page.getByText(cell, { exact: true }));
      await real.keyboard(`{End}${keys}Later`);
      await waitFor(() => expect(stored).toBe(typed));
      await expect(canvasElement.innerText).toContain('Later');

      const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
      await real.keyboard(`{${mod}>}${'z'.repeat(undos)}{/${mod}}`);
      await waitFor(() => expect(stored).toBe(initial));
    },
  };
}

const above = (next: string): [string, string] => [`${TABLE}\n${next}`, `${TABLE}\nLater\n\n${next}`];
const inCallout = (body: string) => `<Callout>\n\n${body}\n</Callout>\n`;

export const LocalAboveComponent = typedAfter('{Enter}', false, ...above(CALLOUT));
export const LocalAboveCodeBlock = typedAfter('{Enter}', false, ...above('```ts\nconst a = 1;\n```\n'));
export const LocalAboveTable = typedAfter('{Enter}', false, ...above('| Other |\n| ----- |\n| Table |\n'));
export const LocalHeaderOnly = typedAfter('{Enter}', false, `${HEADER}\n${CALLOUT}`, `${HEADER}\nLater\n\n${CALLOUT}`, {
  cell: 'Head',
});
export const LocalAtTheEnd = typedAfter('{Enter}', false, TABLE, `${TABLE}\nLater\n`);
// The editor's own history keeps the first letter typed before other text as a step of its own.
export const LocalAboveParagraph = typedAfter('{Enter}', false, `${TABLE}\nBelow\n`, `${TABLE}\nLaterBelow\n`, {
  undos: 2,
});

export const LiveAboveComponent = typedAfter('{Enter}', true, ...above(CALLOUT));
export const LiveInAComponent = typedAfter(
  '{Enter}',
  true,
  inCallout(`${TABLE}\n${CALLOUT}`),
  inCallout(`${TABLE}\nLater\n\n${CALLOUT}`),
);
export const LiveHeaderOnly = typedAfter('{Enter}', true, `${HEADER}\n${CALLOUT}`, `${HEADER}\nLater\n\n${CALLOUT}`, {
  cell: 'Head',
});
export const LiveAtTheEnd = typedAfter('{Enter}', true, TABLE, `${TABLE}\nLater\n`);
export const LiveAboveParagraph = typedAfter('{Enter}', true, `${TABLE}\nBelow\n`, `${TABLE}\nLaterBelow\n`);

const TAB = '{Tab}';
export const LocalTabAboveComponent = typedAfter(TAB, false, ...above(CALLOUT));
export const LocalTabAboveCodeBlock = typedAfter(TAB, false, ...above('```ts\nconst a = 1;\n```\n'));
export const LocalTabAboveTable = typedAfter(TAB, false, ...above('| Other |\n| ----- |\n| Table |\n'));
export const LiveTabAboveComponent = typedAfter(TAB, true, ...above(CALLOUT));
export const LiveTabInADocument = typedAfter(TAB, true, ...above(CALLOUT), { nativeDocument: true });

const SHIFT_TAB = '{Shift>}{Tab}{/Shift}';
const below = (previous: string): [string, string] => [`${previous}\n${TABLE}`, `${previous}\nLater\n\n${TABLE}`];
export const LocalShiftTabBelowComponent = typedAfter(SHIFT_TAB, false, ...below(CALLOUT), { cell: 'Head' });
export const LocalShiftTabAtTheStart = typedAfter(SHIFT_TAB, false, TABLE, `Later\n\n${TABLE}`, { cell: 'Head' });
export const LocalShiftEnterBelowComponent = typedAfter('{Shift>}{Enter}{/Shift}', false, ...below(CALLOUT), {
  cell: 'Head',
});
export const LiveShiftTabBelowComponent = typedAfter(SHIFT_TAB, true, ...below(CALLOUT), { cell: 'Head' });
