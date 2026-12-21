import type { LocalizedEntry } from '@conloca/content-api-client';
import { type PuckApi, useGetPuck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useEffect } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import '../../main.css';
import type { PageEditor } from './PageEditor.js';
import { PageEditorHarness } from './PageEditorCanvas.stories.js';
import { PuckActionBar } from './puck-action-bar.js';

/** The block action bar as Puck shows it on the page editor's canvas, drawn by `PuckActionBar`. */
const meta = {
  title: 'Editor/PuckActionBar',
  component: PuckActionBar,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PuckActionBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Puck's API, handed over by the root field so the play function can select blocks. */
let storyGetPuck: (() => PuckApi) | undefined;

function GetPuckField() {
  const getPuck = useGetPuck();
  useEffect(() => {
    storyGetPuck = getPuck;
  }, [getPuck]);
  return <></>;
}

const CONFIG: ComponentProps<typeof PageEditor>['config'] = {
  root: { fields: { api: { type: 'custom', render: GetPuckField } } },
  components: {
    Section: { fields: { items: { type: 'slot' } }, render: ({ items: Items }) => <Items /> },
    Note: { fields: {}, render: () => <p>Note</p> },
  },
};

const ENTRY: LocalizedEntry = {
  id: 'page-with-a-section',
  type: 'puck',
  kind: 'page',
  site: 'default',
  collection: 'pages',
  localized: {
    locale: 'en',
    pathname: '/page-with-a-section',
    etag: 'meta.content',
    created: '2026-09-23T00:00:00.000Z',
    modified: '2026-09-23T00:00:00.000Z',
    meta: { title: 'Page with a section' },
    content: {
      puckData: {
        root: { props: {} },
        content: [
          { type: 'Section', props: { id: 'Section-1', items: [{ type: 'Note', props: { id: 'Note-1' } }] } },
          { type: 'Note', props: { id: 'Note-2' } },
        ],
      },
    },
  },
};

type ItemSelector = { zone: string; index: number };
const NOTE_IN_SECTION: ItemSelector = { zone: 'Section-1:items', index: 0 };
const NOTE_AT_ROOT: ItemSelector = { zone: 'root:default-zone', index: 1 };

/** Two animation frames: React has committed whatever the last dispatch rendered. */
async function rendered() {
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}

function canvasBody(canvasElement: HTMLElement): HTMLElement {
  const body = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument?.body;
  if (!body) throw new Error('the canvas has not loaded');
  return body;
}

/** Puck also mounts a transparent action bar for a hovered block. Role queries still find its buttons. */
function selectedOverlay(canvasElement: HTMLElement) {
  const [selected, other] = canvasBody(canvasElement).querySelectorAll<HTMLElement>(
    '[class*="_DraggableComponent--isSelected_"]',
  );
  if (!selected || other) throw new Error('expected exactly one selected block overlay');
  return selected;
}

/** Selecting a block shows Puck's actions drawn with `@conloca/ui` icons, and they still act on the selected block. */
export const ActionBarUsesConlocaIconsAndStillActs: Story = {
  name: "the block action bar draws the kit's icons and still selects the parent, duplicates and deletes",
  args: { parentAction: null, children: null },
  beforeEach: () => {
    storyGetPuck = undefined;
  },
  render: () => <PageEditorHarness entry={ENTRY} config={CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const getPuck = await waitFor(
      () => {
        if (!storyGetPuck) throw new Error('Puck has not loaded');
        return storyGetPuck;
      },
      { timeout: 10_000 },
    );
    // Puck reuses the bar's buttons for the next selection and rebinds them when it renders; a click before that
    // acts on the previous block.
    const select = async (itemSelector: ItemSelector) => {
      getPuck().dispatch({ type: 'setUi', ui: { itemSelector } });
      await rendered();
    };
    const action = (name: string) =>
      waitFor(async () => {
        const button = within(selectedOverlay(canvasElement)).getByRole('button', { name });
        await expect(button).toBeVisible();
        return button;
      });
    const sectionItems = () => getPuck().appState.data.content[0]?.props.items ?? [];

    // A block at the page's root has no parent to select.
    await select(NOTE_AT_ROOT);
    await action('Duplicate');
    await expect(within(selectedOverlay(canvasElement)).queryByRole('button', { name: 'Select parent' })).toBeNull();

    await select(NOTE_IN_SECTION);
    const shownBar = (await action('Select parent')).closest('[class*="_ActionBar_"]');
    await expect(shownBar).toBeVisible();
    await expect(shownBar?.querySelectorAll('svg').length).toBe(3);
    await expect(shownBar?.querySelector('.lucide')).toBeNull();

    // Puck selects the copy it made; Delete removes it.
    (await action('Duplicate')).click();
    await waitFor(() => expect(sectionItems()).toHaveLength(2));
    await waitFor(() => expect(getPuck().appState.ui.itemSelector).toEqual({ zone: 'Section-1:items', index: 1 }));
    await rendered();
    const selectedId = getPuck().selectedItem?.props.id;
    await expect(selectedId).not.toBe('Note-1');
    await expect(sectionItems()).toMatchObject([{ props: { id: 'Note-1' } }, { props: { id: selectedId } }]);

    // Hover the original while the copy is selected. Delete must still act on the copy.
    const body = canvasBody(canvasElement);
    const original = body.querySelector('[data-puck-component="Note-1"]');
    if (!original) throw new Error('missing original Note');
    original.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await waitFor(async () => {
      const hovered = body.querySelector<HTMLElement>(
        '[class*="_DraggableComponent--hover_"]:not([class*="_DraggableComponent--isSelected_"])',
      );
      if (!hovered) throw new Error('expected a hovered, unselected block overlay');
      const hoveredDelete = within(hovered).getByRole('button', { name: 'Delete' });
      const selectedDelete = within(selectedOverlay(canvasElement)).getByRole('button', { name: 'Delete' });
      await expect(getPuck().selectedItem?.props.id).toBe(selectedId);
      await expect(hoveredDelete).not.toBe(selectedDelete);
      await expect(selectedDelete).toBeVisible();
    });
    (await action('Delete')).click();
    await waitFor(() => expect(sectionItems()).toHaveLength(1));
    await expect(getPuck().getItemBySelector(NOTE_IN_SECTION)?.props.id).toBe('Note-1');

    await select(NOTE_IN_SECTION);
    (await action('Select parent')).click();
    await waitFor(() => expect(getPuck().appState.ui.itemSelector).toEqual({ zone: 'root:default-zone', index: 0 }));
  },
};
