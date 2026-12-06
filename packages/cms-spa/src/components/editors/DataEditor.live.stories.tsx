import { serializeDoc } from '@conloca/content-api/ydoc';
import {
  ContentAPIClient,
  getContentAPIClient,
  type LocalizedEntry,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ComponentProps, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { createFakeDocChannel, type FakeDocChannel } from '../../../test/fake-doc-channel.js';
import { requiredBio } from '../../../test/fixtures/typia/host-schemas.js';
import type { PresencePeer } from '../../live/messages.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { DataEditor } from './DataEditor.js';

/** A data entry edited live in a real browser: who else is on it, and an entry created here going live at once. */

/** Every id reads as a stored author, as one just created does. */
class AuthorsAPI extends ContentAPIClient {
  override async getLocalized(id: string, locale: string): Promise<LocalizedEntry> {
    return {
      id,
      type: 'json',
      kind: 'data',
      site: 'default',
      collection: 'authors',
      localized: {
        locale,
        etag: 'v1',
        created: '2026-11-01T10:00:00.000Z',
        modified: '2026-11-01T10:00:00.000Z',
        meta: { title: 'Anna' },
        content: { data: { name: 'Anna' } },
      },
    };
  }
}

let live: FakeDocChannel;
let finishCreate: (created: { id: string; etag: string }) => void = () => {};

function installLive() {
  const previousApi = getContentAPIClient();
  const previousUi = getUIConfig();
  setContentAPIClient(new AuthorsAPI());
  live = createFakeDocChannel({ data: { name: 'Anna' } });
  configureUI({ ...previousUi, docChannel: live.channel });
  return () => {
    setContentAPIClient(previousApi);
    configureUI(previousUi);
  };
}

function holdCreate(): Promise<{ id: string; etag: string }> {
  const { promise, resolve } = Promise.withResolvers<{ id: string; etag: string }>();
  finishCreate = resolve;
  return promise;
}

function DataEditorRoute({ id }: Pick<ComponentProps<typeof DataEditor>, 'id'>) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  // The live leave guard needs a data router.
  const [router] = useState(() =>
    createMemoryRouter([
      {
        path: '/',
        element: (
          <DataEditor
            id={id}
            locale="en"
            existingLocales={['en']}
            schema={requiredBio}
            title="Anna"
            create={holdCreate}
          />
        ),
      },
    ]),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

/** The one doc the editor has open. */
function openDocKey(id: string): string {
  const key = [3, 2, 1].map((n) => `data:web:${id}:en#${n}`).find((k) => live.channel.live(k));
  if (!key) throw new Error('No entry doc is open.');
  return key;
}

const meta = {
  title: 'Live/DataEditor',
  component: DataEditorRoute,
  beforeEach: installLive,
} satisfies Meta<typeof DataEditorRoute>;

export default meta;
type Story = StoryObj<typeof meta>;

const peer = (clientId: number, id: string, name: string): PresencePeer => ({
  clientId,
  user: { id, name },
  selection: { blockId: null },
});

/** One avatar per other person: the user's own second tab shows none, and a teammate's two tabs show one. */
export const AvatarsOnePerPerson: Story = {
  args: { id: 'anna' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByLabelText(/^Name/);
    live.channel.receive('presence.peers', {
      docKey: openDocKey('anna'),
      peers: [peer(2, 'u1', 'Ann'), peer(3, 'u2', 'Maria Lopez'), peer(4, 'u2', 'Maria Lopez'), peer(5, 'u3', 'Ben')],
    });
    const list = await canvas.findByRole('list', { name: 'People on this page' });
    await expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await expect(within(list).getByRole('img', { name: 'Maria Lopez' })).toHaveTextContent('ML');
    await expect(within(list).getByRole('img', { name: 'Ben' })).toBeVisible();
  },
};

/** The row over the form shows only while it holds something: here, while someone else is on the entry. */
export const ToolbarOnlyWhileSomeoneElseIsOn: Story = {
  args: { id: 'anna' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByLabelText(/^Name/);
    const docKey = openDocKey('anna');
    live.channel.receive('presence.peers', { docKey, peers: [peer(2, 'u2', 'Maria Lopez')] });
    const toolbar = (await canvas.findByRole('list', { name: 'People on this page' })).parentElement;
    await expect(toolbar).toBeVisible();
    live.channel.receive('presence.peers', { docKey, peers: [] });
    await waitFor(() => expect(canvas.queryByRole('list', { name: 'People on this page' })).toBeNull());
    await expect(toolbar).not.toBeVisible();
  },
};

/** Create creates the entry; typing during the create lands in its doc, and there is no Save after it. */
export const NewEntryGoesLiveOnceCreated: Story = {
  args: { id: '' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const name = await canvas.findByLabelText(/^Name/);
    await userEvent.type(name, 'Bo');
    await userEvent.click(canvas.getByRole('button', { name: 'Create' }));
    // While the create is in flight Create keeps its name and says it is working.
    await expect(canvas.getByRole('button', { name: 'Create' })).toHaveAttribute('aria-busy', 'true');
    await userEvent.type(canvas.getByLabelText(/^Name/), 'b');
    finishCreate({ id: 'new-1', etag: 'e1' });
    await waitFor(() => expect(canvas.queryByRole('button', { name: /^(Save|Create)$/ })).toBeNull());
    await waitFor(() => expect(serializeDoc(live.parent(openDocKey('new-1'))).data).toMatchObject({ name: 'Bob' }));
    await expect(canvas.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Bob');
  },
};

/**
 * While the entry's doc opens, the editor shows the form's fields as skeletons and no loading copy, then the form
 * replaces them where they stood.
 */
export const LoadingShowsTheFormSkeleton: Story = {
  args: { id: 'anna' },
  beforeEach: () => {
    const previousUi = getUIConfig();
    live = createFakeDocChannel({ data: { name: 'Anna' } }, { holdOpen: true });
    configureUI({ ...previousUi, docChannel: live.channel });
    return () => {
      live.releaseOpens();
      configureUI(previousUi);
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Loading data')).toHaveAttribute('role', 'status');
    await expect(canvasElement.querySelectorAll('[aria-busy="true"] [data-slot="skeleton"]')).toHaveLength(8);
    const skeleton = canvasElement.querySelector('[aria-busy="true"]');
    if (!skeleton) throw new Error('No form skeleton.');
    const topWhileLoading = skeleton.getBoundingClientRect().top;
    live.releaseOpens();
    const name = await canvas.findByDisplayValue('Anna');
    await expect(name).toBeVisible();
    await expect(canvasElement.querySelector('[aria-busy="true"]')).toBeNull();
    await expect(name.closest('fieldset')?.getBoundingClientRect().top).toBe(topWhileLoading);
  },
};
