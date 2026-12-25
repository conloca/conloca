import type { DataContext } from '@conloca/content-api-client';
import { type Config, type Data, Puck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { BoundDataProvider, PuckBoundDataBridge } from './PuckBoundData.js';

/**
 * The bridge in Puck itself, with nothing else from the page editor around it: what the canvas shows once the data the
 * page's route binds changes. Saving, undo and live pages are covered in test/page-editor-resolved-data.test.tsx.
 */

const HOME = { id: 'home', pathname: '/', title: 'Home', collection: 'pages' };
const ONE_PAGE: DataContext = { page: HOME, pages: [HOME], collections: {}, locale: 'en', siteName: 'default' };
const TWO_PAGES: DataContext = {
  ...ONE_PAGE,
  pages: [HOME, { id: 'about', pathname: '/about', title: 'About', collection: 'pages' }],
};

const CONFIG: Config = {
  root: { fields: { title: { type: 'text' } } },
  components: {
    PageCount: {
      fields: {},
      resolveData: ({ props }, { metadata }) => ({ props: { ...props, count: metadata.pages?.length } }),
      render: ({ count }) => <p data-page-count="">{count}</p>,
    },
  },
};

const DATA: Data = {
  root: { props: { title: 'Home' } },
  content: [{ type: 'PageCount', props: { id: 'PageCount-1', count: 1 } }],
};

/** Mounted beside Puck's own UI, as the page editor mounts it. Module scope keeps the reference stable for Puck. */
const OVERRIDES = {
  puck: ({ children }: { children: ReactNode }) => (
    <>
      <PuckBoundDataBridge />
      {children}
    </>
  ),
};

/** The button stands in for a page added elsewhere. */
function PuckWithBoundPages() {
  const [metadata, setMetadata] = useState(ONE_PAGE);
  return (
    <BoundDataProvider value={{ config: CONFIG, metadata, resolvedWith: ONE_PAGE, withoutEdit: (show) => show() }}>
      <button type="button" onClick={() => setMetadata(TWO_PAGES)}>
        Add a page
      </button>
      <div style={{ height: '800px' }}>
        <Puck config={CONFIG} data={DATA} metadata={metadata} overrides={OVERRIDES} />
      </div>
    </BoundDataProvider>
  );
}

const meta = {
  title: 'Editor/PuckBoundDataBridge',
  component: PuckBoundDataBridge,
  parameters: { layout: 'fullscreen' },
  render: () => <PuckWithBoundPages />,
} satisfies Meta<typeof PuckBoundDataBridge>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A block on the canvas shows the new bound data, and the text typed before it arrived stays in its field. */
export const ShowsNewBoundDataAndKeepsTheEdit: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pageCount = () =>
      canvasElement
        .querySelector<HTMLIFrameElement>('iframe#preview-frame')
        ?.contentDocument?.querySelector('[data-page-count]')?.textContent;
    await waitFor(() => expect(pageCount()).toBe('1'), { timeout: 10_000 });
    const title = await canvas.findByRole('textbox', { name: 'title' });
    await userEvent.type(title, ', edited');

    await userEvent.click(canvas.getByRole('button', { name: 'Add a page' }));

    await waitFor(() => expect(pageCount()).toBe('2'), { timeout: 5_000 });
    await expect(canvas.getByRole('textbox', { name: 'title' })).toBe(title);
    await expect(title).toHaveValue('Home, edited');
  },
};
