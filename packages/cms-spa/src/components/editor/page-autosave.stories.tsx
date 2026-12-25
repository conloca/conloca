import type { Config, Data } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { SaveStatusSlot } from './EditorHeader.js';
import { AutosaveNotices } from './page-autosave.js';
import { createPutWriter, type WriteAnswer } from './put-writer.js';

const config: Config = {
  components: {
    Hero: { label: 'Hero', fields: { title: { type: 'text', label: 'Hero title' } }, render: () => <div /> },
  },
};

const titled = (title: string): Data => ({
  root: { props: {} },
  content: [{ type: 'Hero', props: { id: 'hero-1', title } }],
});

const BUSY = contentFailureMessage({ reason: 'busy' }, '');
const landed: WriteAnswer = { kind: 'landed', etag: 'v3', merged: false };

/** Gets the page each save sends. */
const save = fn();

/**
 * What the page editor shows about a title just changed from "Sale" to "Spring sale", with its real writer. Each save
 * gets the next of `answers`; one without an answer stays out. On disk the title is "Summer sale" by then, which only a
 * `stale` answer makes the writer read.
 */
function AutosavingPage({ answers }: { answers: WriteAnswer[] }) {
  const [writer] = useState(() => {
    const left = [...answers];
    return createPutWriter({
      initial: { etag: 'v1', data: titled('Sale') },
      write: async (data) => {
        save(data);
        return left.shift() ?? new Promise<WriteAnswer>(() => {});
      },
      read: async () => ({ etag: 'v2', data: titled('Summer sale'), lostWrite: false }),
      prepare: (data) => data,
      goneMessage: contentFailureMessage({ reason: 'not_found' }, ''),
    });
  });
  const state = useSyncExternalStore(writer.subscribe, writer.state);
  useEffect(() => {
    writer.change(titled('Spring sale'), true);
    void writer.flush();
  }, [writer]);
  return (
    <div className="flex h-screen flex-col bg-page">
      <AutosaveNotices writer={writer} state={state} data={titled('Spring sale')} config={config} />
      <div className="flex justify-end p-2">
        <SaveStatusSlot saveState={state.status} />
      </div>
    </div>
  );
}

/** A visual page on local files saves by itself: its save status, and above the canvas what needs the author. */
const meta = {
  component: AutosaveNotices,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj;

const status = (canvasElement: HTMLElement) =>
  within(within(canvasElement).getByRole('status', { name: 'Save status' }));

/** The save is out: only the status says so. */
export const Saving: Story = {
  render: () => <AutosavingPage answers={[]} />,
  play: async ({ canvasElement }) => {
    await expect(await status(canvasElement).findByText('Saving…')).toBeVisible();
    await expect(within(canvasElement).queryByRole('alert')).toBeNull();
  },
};

/** The change is on disk. */
export const Saved: Story = {
  render: () => <AutosavingPage answers={[landed]} />,
  play: async ({ canvasElement }) => {
    await expect(await status(canvasElement).findByText('Saved')).toBeVisible();
    await expect(within(canvasElement).queryByRole('alert')).toBeNull();
    await expect(save).toHaveBeenCalledTimes(1);
    await expect(save).toHaveBeenCalledWith(titled('Spring sale'));
  },
};

/** The server refused the save: the notice says why and offers Try again. */
export const NotSaved: Story = {
  render: () => <AutosavingPage answers={[{ kind: 'refused', message: BUSY }]} />,
  play: async ({ canvasElement }) => {
    const notice = await within(canvasElement).findByRole('alert');
    await expect(notice).toHaveTextContent(`Not saved: ${BUSY}`);
    await expect(within(notice).getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(status(canvasElement).getByText('Not saved')).toBeVisible();
  },
};

/** The server is stopped: the notice says so and that the page is sent again, and goes once it is saved. */
export const NoAnswer: Story = {
  render: () => <AutosavingPage answers={[{ kind: 'failed' }, landed]} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const notice = await canvas.findByRole('alert');
    await expect(notice).toHaveTextContent("Not saved: the server isn't answering. Conloca keeps trying.");
    await expect(within(notice).queryByRole('button')).toBeNull();
    await expect(await status(canvasElement).findByText('Saved')).toBeVisible();
    await expect(canvas.queryByRole('alert')).toBeNull();
    await expect(save).toHaveBeenCalledTimes(2);
  },
};

/** Try again sends the same change, and the notice goes once it is saved. */
export const TryAgainSaves: Story = {
  render: () => <AutosavingPage answers={[{ kind: 'refused', message: BUSY }, landed]} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Try again' }));
    await expect(await status(canvasElement).findByText('Saved')).toBeVisible();
    await expect(canvas.queryByRole('alert')).toBeNull();
    await expect(save).toHaveBeenCalledTimes(2);
    await expect(save).toHaveBeenLastCalledWith(titled('Spring sale'));
  },
};

const changedElsewhere = { name: 'Hero title on Hero, changed elsewhere' };

/** The same field was changed elsewhere: both values side by side, and nothing is saved before a choice. */
export const ChangedOnBothSides: Story = {
  render: () => <AutosavingPage answers={[{ kind: 'stale' }]} />,
  play: async ({ canvasElement }) => {
    const field = within(await within(canvasElement).findByRole('group', changedElsewhere));
    await expect(field.getByRole('radio', { name: 'Yours' })).toHaveAccessibleDescription('Spring sale');
    await expect(field.getByRole('radio', { name: 'The other version' })).toHaveAccessibleDescription('Summer sale');
    await expect(status(canvasElement).getByText('Conflict')).toBeVisible();
    await expect(save).toHaveBeenCalledTimes(1);
  },
};

/** The choice goes and the page is saved with the chosen title. */
function choosing(choice: 'Yours' | 'The other version', title: string): Story {
  return {
    render: () => <AutosavingPage answers={[{ kind: 'stale' }, landed]} />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const field = within(await canvas.findByRole('group', changedElsewhere));
      await userEvent.click(field.getByRole('radio', { name: choice }));
      await userEvent.click(field.getByRole('button', { name: 'Save choice' }));
      await expect(await status(canvasElement).findByText('Saved')).toBeVisible();
      await expect(canvas.queryByRole('group', changedElsewhere)).toBeNull();
      await expect(save).toHaveBeenLastCalledWith(titled(title));
    },
  };
}

export const ChoosingYoursSavesIt = choosing('Yours', 'Spring sale');
export const ChoosingTheOtherVersionSavesIt = choosing('The other version', 'Summer sale');
