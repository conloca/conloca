import type { LocalizedEntry } from '@conloca/content-api-client';
import { type PuckApi, useGetPuck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useEffect } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { smallViewport } from '../../../.storybook/reachable.js';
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

/** Puck also mounts an action bar for a hovered block, so a query on the whole canvas can find two. */
function selectedOverlay(canvasElement: HTMLElement) {
  const [selected, other] = canvasBody(canvasElement).querySelectorAll<HTMLElement>(
    '[class*="_DraggableComponent--isSelected_"]',
  );
  if (!selected || other) throw new Error('expected exactly one selected block overlay');
  return selected;
}

/** The bar's buttons the browser lets take focus, which are the ones Tab stops at. */
function focusableActions(overlay: HTMLElement): string[] {
  const buttons = [...overlay.querySelectorAll('button')];
  return buttons
    .filter((button) => {
      button.focus();
      return button.ownerDocument.activeElement === button;
    })
    .map((button) => button.title);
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

    // Hover the original while the copy is selected. Only the copy's bar takes focus, and Delete acts on the copy.
    const body = canvasBody(canvasElement);
    const original = body.querySelector('[data-puck-component="Note-1"]');
    if (!original) throw new Error('missing original Note');
    original.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await waitFor(async () => {
      const hovered = body.querySelector<HTMLElement>(
        '[class*="_DraggableComponent--hover_"]:not([class*="_DraggableComponent--isSelected_"])',
      );
      if (!hovered) throw new Error('expected a hovered, unselected block overlay');
      await expect(focusableActions(hovered)).toEqual([]);
      await expect(focusableActions(selectedOverlay(canvasElement))).toEqual(['Select parent', 'Duplicate', 'Delete']);
      await expect(getPuck().selectedItem?.props.id).toBe(selectedId);
    });
    (await action('Delete')).click();
    await waitFor(() => expect(sectionItems()).toHaveLength(1));
    await expect(getPuck().getItemBySelector(NOTE_IN_SECTION)?.props.id).toBe('Note-1');

    await select(NOTE_IN_SECTION);
    (await action('Select parent')).click();
    await waitFor(() => expect(getPuck().appState.ui.itemSelector).toEqual({ zone: 'root:default-zone', index: 0 }));
  },
};

const LONG_NAME = 'Call to action with a picture';

/** Blocks whose bar has no room where Puck puts it: at the page's top, in a quarter-width column, with a long name. */
const CROWDED_CONFIG: ComponentProps<typeof PageEditor>['config'] = {
  ...CONFIG,
  components: {
    ...CONFIG.components,
    Row: {
      fields: { items: { type: 'slot' } },
      render: ({ items: Items }) => <Items style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }} />,
    },
    [LONG_NAME]: { fields: {}, render: () => <p>Call to action</p> },
    Text: { fields: { body: { type: 'richtext', contentEditable: true } }, render: ({ body }) => <div>{body}</div> },
    Tall: { fields: {}, render: () => <div style={{ height: '6000px' }}>Tall</div> },
  },
};

const CROWDED_ENTRY: LocalizedEntry = {
  ...ENTRY,
  localized: {
    ...ENTRY.localized,
    content: {
      puckData: {
        root: { props: {} },
        content: [
          { type: 'Section', props: { id: 'Section-1', items: [{ type: 'Note', props: { id: 'Note-1' } }] } },
          { type: 'Note', props: { id: 'Note-2' } },
          {
            type: 'Row',
            props: {
              id: 'Row-1',
              items: [
                { type: LONG_NAME, props: { id: 'First-1' } },
                { type: 'Note', props: { id: 'Note-3' } },
                { type: 'Note', props: { id: 'Note-4' } },
                { type: LONG_NAME, props: { id: 'Last-1' } },
              ],
            },
          },
          { type: 'Text', props: { id: 'Text-1', body: '<p>Text</p>' } },
          { type: 'Tall', props: { id: 'Tall-1' } },
        ],
      },
    },
  },
};

const CROWDED_BLOCKS = {
  'at the top, in a section': NOTE_IN_SECTION,
  'at the top': NOTE_AT_ROOT,
  'in the first column': { zone: 'Row-1:items', index: 0 },
  'in the last column': { zone: 'Row-1:items', index: 3 },
  'taller than the canvas': { zone: 'root:default-zone', index: 4 },
} satisfies Record<string, ItemSelector>;

const PANELS = {
  'both panels': { leftSideBarVisible: true, rightSideBarVisible: true },
  'the left panel': { leftSideBarVisible: true, rightSideBarVisible: false },
  'no panels': { leftSideBarVisible: false, rightSideBarVisible: false },
};

/**
 * The selected block's actions a mouse press misses: some of the button is cut off, something else lies over it, or it
 * hangs out of the bar, where its light icon cannot be seen.
 */
function missedActions(canvasElement: HTMLElement): string[] {
  const frame = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame');
  if (!frame?.contentWindow) throw new Error('the canvas has not loaded');
  const page = frame.contentWindow.document;
  const frameBox = frame.getBoundingClientRect();
  const zoom = frameBox.width / frame.contentWindow.innerWidth;
  const bar = selectedOverlay(canvasElement).querySelector('[class*="_ActionBar_"]');
  if (!bar) throw new Error('the selected block has no action bar yet');
  const barBox = bar.getBoundingClientRect();
  const buttons = [...bar.querySelectorAll('button')];
  return buttons
    .filter((button) => {
      const box = button.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const inset = 2 / zoom;
      const presses: [number, number][] = [
        [x, y],
        [box.left + inset, y],
        [box.right - inset, y],
        [x, box.top + inset],
        [x, box.bottom - inset],
      ];
      return !presses.every(
        ([left, top]) =>
          left < barBox.right &&
          top < barBox.bottom &&
          button.contains(page.elementFromPoint(left, top)) &&
          document.elementFromPoint(frameBox.left + left * zoom, frameBox.top + top * zoom) === frame,
      );
    })
    .map((button) => button.title);
}

/** At automatic zoom each action of the selected block can be pressed, whichever panels are open beside the canvas. */
function actionsStayClickable(screen: string, viewport: Partial<Story>): Story {
  return {
    ...viewport,
    name: `at automatic zoom every action of the selected block takes a click on ${screen}`,
    args: { parentAction: null, children: null },
    beforeEach: () => {
      storyGetPuck = undefined;
    },
    render: () => <PageEditorHarness entry={CROWDED_ENTRY} config={CROWDED_CONFIG} onOpenMetadata={() => {}} />,
    play: async ({ canvasElement }) => {
      const getPuck = await waitFor(
        () => {
          if (!storyGetPuck) throw new Error('Puck has not loaded');
          return storyGetPuck;
        },
        { timeout: 10_000 },
      );
      const missed: string[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- one editor: each selection settles before the next */
      for (const [panels, ui] of Object.entries(PANELS)) {
        for (const [place, itemSelector] of Object.entries(CROWDED_BLOCKS)) {
          getPuck().dispatch({ type: 'setUi', ui: { ...ui, itemSelector } });
          await rendered();
          await waitFor(() => expect(missedActions(canvasElement)).toEqual([])).catch(() => {
            missed.push(`${panels}, block ${place}: ${missedActions(canvasElement).join()}`);
          });
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await expect(missed).toEqual([]);

      // A block scrolled away takes its bar along: nothing on screen acts on a block the author cannot see.
      getPuck().dispatch({ type: 'setUi', ui: { itemSelector: NOTE_AT_ROOT } });
      await rendered();
      await waitFor(() => expect(missedActions(canvasElement)).toEqual([]));
      canvasBody(canvasElement).ownerDocument.documentElement.scrollTop = 3000;
      await waitFor(() => expect(missedActions(canvasElement)).toEqual(['Duplicate', 'Delete']));
    },
  };
}

/** The formatting buttons join the bar of a rich text being edited, which no longer fits between two open panels. */
const richTextBarWraps: Story = {
  name: 'between two open panels the action bar of a rich text being edited wraps, every button in it',
  args: { parentAction: null, children: null },
  beforeEach: () => {
    storyGetPuck = undefined;
  },
  render: () => <PageEditorHarness entry={CROWDED_ENTRY} config={CROWDED_CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        if (!storyGetPuck) throw new Error('Puck has not loaded');
        const itemSelector = { zone: 'root:default-zone', index: 3 };
        storyGetPuck().dispatch({ type: 'setUi', ui: { ...PANELS['both panels'], itemSelector } });
      },
      { timeout: 10_000 },
    );
    await waitFor(
      () => {
        canvasBody(canvasElement).querySelector<HTMLElement>('.ProseMirror')?.focus();
        return expect(within(selectedOverlay(canvasElement)).getByRole('button', { name: 'Bold' })).toBeVisible();
      },
      { timeout: 10_000 },
    );
    await waitFor(() => expect(missedActions(canvasElement)).toEqual([]));
  },
};

const wideViewport = (width: number) => ({
  parameters: {
    viewport: { options: { screen: { name: `${width}px`, styles: { width: `${width}px`, height: '900px' } } } },
  },
  globals: { viewport: { value: 'screen', isRotated: false } },
});

export const ActionsStayClickableOnAPhone = actionsStayClickable('a phone', smallViewport('phone375'));
export const ActionsStayClickableOnASmallTablet = actionsStayClickable('a 640px tablet', wideViewport(640));
export const ActionsStayClickableOnATablet = actionsStayClickable('a 768px tablet', wideViewport(768));
export const ActionsStayClickableOnALaptop = actionsStayClickable('a 1024px laptop', wideViewport(1024));
export const RichTextBarWrapsOnASmallTablet: Story = { ...richTextBarWraps, ...wideViewport(640) };
