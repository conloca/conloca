import type { Meta, StoryObj } from '@storybook/react-vite';
import React, { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { expectBusyIgnoresPresses } from '../../../.storybook/press-busy.js';
import { expectButtonsReachable } from '../../../.storybook/reachable.js';
import '../../main.css';
import type { PageMetadata } from '../../types.js';
import { pageSettingsSaveError } from '../../utils/pageMetadata.js';
import { PageMetadataDialog } from './PageMetadataDialog.js';

let finishWrite: (() => void) | undefined;
/** Writes the dialog started, across the story. */
let writes = 0;
const savedPage: PageMetadata = {
  title: 'Saved article',
  pathname: '/article',
  description: 'An article being edited.',
  customMeta: {},
  publishDate: null,
  unpublishDate: null,
  collection: 'pages',
  type: 'puck',
};

/** Real settings dialog with a controllable response, not a live production write. */
function SaveHarness({ reject = false }: { reject?: boolean }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('No write submitted');
  const save = async (metadata: PageMetadata) => {
    writes += 1;
    setStatus(`Pending write: ${metadata.title}`);
    await new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    setStatus('Server response received');
    if (reject) throw new Error('Storage unavailable. Your draft has not been saved.');
  };
  return (
    <main style={{ padding: 40, minHeight: '100vh', background: '#f7f8fa', color: '#17202a' }}>
      <h1 style={{ fontSize: 26, fontWeight: 600 }}>Page settings · save lifecycle</h1>
      <p style={{ marginTop: 12 }}>Real editor component with a controlled server response.</p>
      <p role="status" style={{ margin: '24px 0' }}>
        {status}
      </p>
      <button
        type="button"
        onClick={() => setOpen(true)}
        style={{ padding: '10px 18px', background: '#173de8', color: 'white', borderRadius: 6 }}
      >
        Page settings
      </button>
      <PageMetadataDialog open={open} onOpenChange={setOpen} page={savedPage} onSave={save} />
    </main>
  );
}
const meta = {
  title: 'Editor/PageSettingsSaveLifecycle',
  component: SaveHarness,
  parameters: { layout: 'fullscreen' },
  args: { reject: false },
  render: (args) => (
    <React.StrictMode>
      <SaveHarness {...args} />
    </React.StrictMode>
  ),
} satisfies Meta<typeof SaveHarness>;
export default meta;
type Story = StoryObj<typeof meta>;

const windowOf = (width: number, height: number) => ({
  parameters: {
    viewport: {
      options: { sized: { name: `${width}×${height}`, styles: { width: `${width}px`, height: `${height}px` } } },
    },
  },
  globals: { viewport: { value: 'sized', isRotated: false } },
});

/** Whether `element` starts inside the window with nothing over it: a part scrolled out of view does not count. */
function isInView(element: HTMLElement): boolean {
  const { top, bottom, left, right } = element.getBoundingClientRect();
  const shown = element.ownerDocument.elementFromPoint((left + right) / 2, top + Math.min(8, (bottom - top) / 2));
  return top >= 0 && shown !== null && element.contains(shown);
}

async function startWrite(canvasElement: HTMLElement) {
  const view = within(canvasElement.ownerDocument.body);
  await userEvent.click(view.getByRole('button', { name: 'Page settings' }));
  const title = await view.findByRole('textbox', { name: /^Title/ });
  await userEvent.clear(title);
  await userEvent.type(title, 'First saved draft');
  await userEvent.click(view.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(view.getByRole('status', { hidden: true })).toHaveTextContent('Pending write'));
  return view;
}
async function finish(view: ReturnType<typeof within>) {
  if (!finishWrite) throw new Error('No pending write');
  finishWrite();
  await waitFor(() => expect(view.getByRole('status', { hidden: true })).toHaveTextContent('Server response received'));
}

export const ReopenedDraftSurvives: Story = {
  play: async ({ canvasElement }) => {
    const view = await startWrite(canvasElement);
    await userEvent.click(view.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(view.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(view.getByRole('button', { name: 'Page settings' }));
    const title = await view.findByRole('textbox', { name: /^Title/ });
    await userEvent.clear(title);
    await userEvent.type(title, 'New unsaved draft');
    await finish(view);
    expect(view.getByRole('dialog')).toBeInTheDocument();
    expect(view.getByRole('textbox', { name: /^Title/ })).toHaveValue('New unsaved draft');
  },
};
export const EditsDuringWriteSurvive: Story = {
  play: async ({ canvasElement }) => {
    const view = await startWrite(canvasElement);
    const title = view.getByRole('textbox', { name: /^Title/ });
    await userEvent.clear(title);
    await userEvent.type(title, 'Newer unsaved changes');
    await finish(view);
    expect(view.getByRole('dialog')).toBeInTheDocument();
    expect(view.getByRole('textbox', { name: /^Title/ })).toHaveValue('Newer unsaved changes');
    expect(view.getByRole('button', { name: 'Save' })).toBeEnabled();
  },
};
export const FailedSaveKeepsDraft: Story = {
  args: { reject: true },
  ...windowOf(1200, 600),
  play: async ({ canvasElement }) => {
    const view = await startWrite(canvasElement);
    await finish(view);
    await waitFor(() => expect(view.getByRole('alert')).toHaveTextContent('Storage unavailable'));
    await expect(isInView(view.getByRole('alert'))).toBe(true);
    expect(view.getByRole('textbox', { name: /^Title/ })).toHaveValue('First saved draft');
    expect(view.getByRole('button', { name: 'Save' })).toBeEnabled();
  },
};

const CLASH_MESSAGE =
  'This page changed while you were editing (last edited by Maria), and nothing was saved. Choose which value to keep, then press Save.';

/** Saves refused until one is sent from the page as it is now, whose title someone else changed. */
function ClashHarness({ onSave }: { onSave: (metadata: PageMetadata) => void }) {
  const [open, setOpen] = useState(true);
  const save = async (metadata: PageMetadata, etag: string | undefined) => {
    onSave(metadata);
    if (etag === 'newer') return;
    throw pageSettingsSaveError(
      {
        success: false,
        reason: 'stale_write',
        conflictDetails: { metaChanged: true, contentChanged: false, changedBy: 'Maria' },
      },
      { page: { ...savedPage, title: 'Pricing for teams' }, etag: 'newer' },
    );
  };
  return <PageMetadataDialog open={open} onOpenChange={setOpen} page={savedPage} etag="opened" onSave={save} />;
}

/** A title changed on both sides: the refusal shows beside Save, and the author's choice is what the next Save sends. */
function clashAt(width: number, height: number): StoryObj<typeof ClashHarness> {
  return {
    args: { onSave: fn() },
    render: (args) => <ClashHarness {...args} />,
    ...windowOf(width, height),
    play: async ({ args, canvasElement }) => {
      await waitFor(() => expect(window.innerHeight).toBe(height));
      const view = within(canvasElement.ownerDocument.body);
      const title = await view.findByRole('textbox', { name: /^Title/ });
      await userEvent.clear(title);
      await userEvent.type(title, 'Mine');
      await userEvent.click(view.getByRole('button', { name: 'Save' }));
      const alert = await view.findByRole('alert');
      await expect(alert).toHaveTextContent(CLASH_MESSAGE);
      await expect(isInView(alert)).toBe(true);
      await expectButtonsReachable(view.getByRole('dialog'), ['Save choice', 'Save']);
      await expect(title).toHaveValue('Mine');
      await expect(view.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
      const picker = within(view.getByRole('group', { name: 'Title, changed elsewhere' }));
      await userEvent.click(picker.getByRole('radio', { name: 'Yours' }));
      await userEvent.click(picker.getByRole('button', { name: 'Save choice' }));
      await userEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(args.onSave).toHaveBeenCalledTimes(2));
      await expect(args.onSave).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Mine' }));
      await waitFor(() => expect(view.queryByRole('dialog')).not.toBeInTheDocument());
    },
  };
}

export const ClashAsksWhichToKeep = clashAt(1200, 900);
export const ClashOnLaptop = clashAt(1200, 600);
export const ClashInShortWindow = clashAt(800, 400);
export const ClashInShortestWindow = clashAt(800, 300);
export const ClashOnPhone = clashAt(320, 568);

/** While the settings save, Save keeps focus and ignores click, Enter and Space, and its form does not submit. */
export const SavingIgnoresPresses: Story = {
  beforeEach: () => {
    writes = 0;
  },
  play: async ({ canvasElement }) => {
    const view = await startWrite(canvasElement);
    await expect(writes).toBe(1);
    await expectBusyIgnoresPresses(view.getByRole('button', { name: 'Saving…' }), () => writes);
    await finish(view);
  },
};
