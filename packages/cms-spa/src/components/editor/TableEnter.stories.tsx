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
 * Enter in the last row of a table, with real keys: what is typed next is in the text below the table, whatever follows
 * it, and undo takes it back. In the local editor and in a co-edited text.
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
  return (
    <QueryClientProvider client={queryClient}>
      <CMSMDXEditor
        value={initial}
        onChange={(markdown) => {
          if (!live) stored = markdown;
        }}
        fragment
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

/** Presses Enter in the cell that shows `cell`, types on at once, and expects `typed` stored; undo gives `initial`. */
function typedAfterEnter(
  live: boolean,
  initial: string,
  typed: string,
  { cell = 'Last', undos = 1 } = {},
): StoryObj<typeof meta> {
  return {
    args: { initial, live },
    play: async ({ canvasElement }) => {
      // The browser runner that sends real keys is not in the static catalog build.
      const { page, userEvent: real } = await import('vitest/browser');
      await real.click(page.getByText(cell, { exact: true }));
      await real.keyboard('{End}{Enter}Later');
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

export const LocalAboveComponent = typedAfterEnter(false, ...above(CALLOUT));
export const LocalAboveCodeBlock = typedAfterEnter(false, ...above('```ts\nconst a = 1;\n```\n'));
export const LocalAboveTable = typedAfterEnter(false, ...above('| Other |\n| ----- |\n| Table |\n'));
export const LocalHeaderOnly = typedAfterEnter(false, `${HEADER}\n${CALLOUT}`, `${HEADER}\nLater\n\n${CALLOUT}`, {
  cell: 'Head',
});
export const LocalAtTheEnd = typedAfterEnter(false, TABLE, `${TABLE}\nLater\n`);
// The editor's own history keeps the first letter typed before other text as a step of its own.
export const LocalAboveParagraph = typedAfterEnter(false, `${TABLE}\nBelow\n`, `${TABLE}\nLaterBelow\n`, { undos: 2 });

export const LiveAboveComponent = typedAfterEnter(true, ...above(CALLOUT));
export const LiveInAComponent = typedAfterEnter(
  true,
  inCallout(`${TABLE}\n${CALLOUT}`),
  inCallout(`${TABLE}\nLater\n\n${CALLOUT}`),
);
export const LiveHeaderOnly = typedAfterEnter(true, `${HEADER}\n${CALLOUT}`, `${HEADER}\nLater\n\n${CALLOUT}`, {
  cell: 'Head',
});
export const LiveAtTheEnd = typedAfterEnter(true, TABLE, `${TABLE}\nLater\n`);
export const LiveAboveParagraph = typedAfterEnter(true, `${TABLE}\nBelow\n`, `${TABLE}\nLaterBelow\n`);
