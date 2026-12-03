/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { PageMetadataDialog } from '../src/components/dialogs/PageMetadataDialog.js';
import { definePageSchema } from '../src/page-schema-define.js';
import { setPageSchemas } from '../src/page-schemas.js';
import type { PageMetadata } from '../src/types.js';
import { configureUI } from '../src/ui-config.js';
import { buildMetadataUpdate, extractPageMetadata } from '../src/utils/pageMetadata.js';
import { titleFields } from './fixtures/typia/host-schemas.js';

/** A page whose schedule was written by hand: a date, and a date-time with an offset and seconds. */
const page = extractPageMetadata(
  {
    collection: 'pages',
    type: 'mdx',
    localized: {
      meta: { title: 'Notes' },
      pathname: '/notes',
      publishAt: '2024-01-01',
      unpublishAt: '2030-06-30T12:00:30+02:00',
    },
  },
  null,
);

beforeEach(() => setPageSchemas({}));
afterEach(() => {
  cleanup();
  setPageSchemas({});
  configureUI({});
});

function Editor({ onSave }: { onSave: (metadata: PageMetadata) => Promise<void> }) {
  const [open, setOpen] = useState(true);
  return <PageMetadataDialog open={open} onOpenChange={setOpen} page={page} onSave={onSave} />;
}

/** The update a page-settings save sends after `edit` runs on the open dialog. */
async function savedUpdate(edit: () => void) {
  const save = mock(async (_metadata: PageMetadata) => {});
  render(<Editor onSave={save} />);
  await screen.findByRole('dialog');
  edit();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const metadata = save.mock.calls[0]?.[0];
  if (metadata === undefined) throw new Error('no save');
  return buildMetadataUpdate(metadata);
}

describe('page settings save and the schedule dates', () => {
  test('a save that leaves the dates alone sends them back as they were written', async () => {
    const update = await savedUpdate(() =>
      fireEvent.change(screen.getByRole('textbox', { name: /^Title/ }), { target: { value: 'Renamed' } }),
    );
    expect(update.publishAt).toBe('2024-01-01');
    expect(update.unpublishAt).toBe('2030-06-30T12:00:30+02:00');
  });

  test('a changed date is sent as the new instant', async () => {
    const update = await savedUpdate(() =>
      fireEvent.change(screen.getByLabelText(/^Publish/), { target: { value: '2024-02-03T04:05' } }),
    );
    expect(update.publishAt).toBe(new Date('2024-02-03T04:05').toISOString());
    expect(update.unpublishAt).toBe('2030-06-30T12:00:30+02:00');
  });
});

describe("the note under page settings' publish dates", () => {
  test('shows the publish date note under the date fields', async () => {
    render(<PageMetadataDialog open page={page} publishDateNote="Goes live at the next deploy." />);
    const note = await screen.findByText('Goes live at the next deploy.');
    expect(
      screen.getByLabelText(/^Unpublish At/).compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('the date fields name the note as their description', async () => {
    render(<PageMetadataDialog open page={page} publishDateNote="Goes live at the next deploy." />);
    const note = await screen.findByText('Goes live at the next deploy.');
    expect(note.id).not.toBe('');
    for (const field of [/^Publish At/, /^Unpublish At/]) {
      expect(screen.getByLabelText(field).getAttribute('aria-describedby')).toBe(note.id);
    }
  });

  test.each([
    ['minimal', true],
    ['none', false],
  ] as const)("shows the note in the page schema's %s core-fields mode: %p", async (mode, shown) => {
    // In 'none' the site's schema owns every core field, the dates included.
    setPageSchemas({ '/': definePageSchema({ schema: titleFields, coreFields: { mode } }) });
    render(<PageMetadataDialog open page={page} publishDateNote="Goes live at the next deploy." />);
    await screen.findByRole('dialog');
    expect(screen.queryByText('Goes live at the next deploy.') !== null).toBe(shown);
  });

  test("asks the editor's host for the note each time the dialog opens", async () => {
    const read = mock(async () => 'Goes live at the next deploy.');
    configureUI({ publishDateNote: read });
    const view = render(<PageMetadataDialog open page={page} />);
    await screen.findByText('Goes live at the next deploy.');
    view.rerender(<PageMetadataDialog open={false} page={page} />);
    view.rerender(<PageMetadataDialog open page={page} />);
    await screen.findByText('Goes live at the next deploy.');
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('shows no note when the host answers none or refuses', async () => {
    configureUI({ publishDateNote: async () => null });
    const view = render(<PageMetadataDialog open page={page} />);
    await screen.findByRole('dialog');
    await act(async () => {});
    expect(screen.queryByText(/next deploy/)).toBeNull();
    // No description that names an element which is not there.
    expect(screen.getByLabelText(/^Publish At/).hasAttribute('aria-describedby')).toBe(false);
    configureUI({ publishDateNote: () => Promise.reject(new Error('Method not allowed')) });
    view.rerender(<PageMetadataDialog open={false} page={page} />);
    view.rerender(<PageMetadataDialog open page={page} />);
    await screen.findByRole('dialog');
    await act(async () => {});
    expect(screen.queryByText(/next deploy/)).toBeNull();
  });
});
