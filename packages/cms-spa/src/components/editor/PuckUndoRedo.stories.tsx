import { type Config, type Data, Puck, type PuckApi, useGetPuck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, useEffect } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { PUCK_ROOT_DROP_ZONE } from './DrawerItemOverride.js';
import { PuckUndoRedo } from './PuckUndoRedo.js';

/**
 * Undo and Redo in Puck's canvas controls with nothing else from the page editor around them, so without a live
 * document they step through Puck's own history. The page editor's own stories (PageEditorCanvas) cover the live page.
 */

/** Puck's API, handed over from inside <Puck> for the play function. */
interface HandedOver {
  getPuck?: () => PuckApi;
}

const handedOver: HandedOver = {};

function HandOverPuck() {
  const getPuck = useGetPuck();
  useEffect(() => {
    handedOver.getPuck = getPuck;
    return () => {
      handedOver.getPuck = undefined;
    };
  }, [getPuck]);
  return null;
}

const CONFIG: Config = { components: { Note: { fields: {}, render: () => <p>Note</p> } } };
const NO_BLOCKS: Data = { content: [], root: { props: {} } };

/** Mounted beside Puck's own UI, as the page editor mounts it. Module scope keeps the reference stable for Puck. */
const OVERRIDES = {
  puck: ({ children }: { children: ReactNode }) => (
    <>
      <HandOverPuck />
      <PuckUndoRedo />
      {children}
    </>
  ),
};

const meta = {
  title: 'Editor/PuckUndoRedo',
  component: PuckUndoRedo,
  parameters: { layout: 'fullscreen' },
  render: () => (
    <div style={{ height: '800px' }}>
      <Puck config={CONFIG} data={NO_BLOCKS} overrides={OVERRIDES} />
    </div>
  ),
} satisfies Meta<typeof PuckUndoRedo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Undo and Redo come first in the canvas controls, idle on a fresh page; then they step one insert back and forth. */
export const StepsThroughPuckHistory: Story = {
  play: async ({ canvasElement }) => {
    const controls = await waitFor(
      () => {
        const found = canvasElement.querySelector<HTMLElement>('[class*="_ViewportControls-actionsInner_"]');
        if (!found) throw new Error('Puck has not drawn its canvas controls yet');
        return found;
      },
      { timeout: 10_000 },
    );
    const undo = await within(controls).findByRole('button', { name: 'Undo' });
    const redo = within(controls).getByRole('button', { name: 'Redo' });
    await expect(controls.firstElementChild?.contains(undo)).toBe(true);
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();

    const getPuck = await waitFor(() => {
      if (!handedOver.getPuck) throw new Error('Puck has not handed over its API yet');
      return handedOver.getPuck;
    });
    getPuck().dispatch({
      type: 'insert',
      componentType: 'Note',
      destinationZone: PUCK_ROOT_DROP_ZONE,
      destinationIndex: 0,
    });
    await waitFor(() => expect(undo).toBeEnabled());

    await userEvent.click(undo);
    await waitFor(() => expect(getPuck().appState.data.content).toHaveLength(0));
    await waitFor(() => expect(redo).toBeEnabled());

    await userEvent.click(redo);
    await waitFor(() => expect(getPuck().appState.data.content).toHaveLength(1));
    await waitFor(() => expect(redo).toBeDisabled());
  },
};
