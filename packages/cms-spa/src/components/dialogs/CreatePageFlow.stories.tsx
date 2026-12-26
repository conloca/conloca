import { ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { UserEvent } from 'vitest/browser';
import { expectBusyIgnoresPresses } from '../../../.storybook/press-busy.js';
import '../../main.css';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { CreatePageDialog } from './CreatePageDialog.js';
import { CreatePageFlow } from './CreatePageFlow.js';

/**
 * The create-page dialog as the Dashboard and the Pages list open it. The content API answers in
 * memory with `taken` for the one path the stories name, and `available` for every other.
 */

const TAKEN_PATH = '/about';

/** Every path answer waits for this; a story that acts during the check holds it. */
let answersHeld: Promise<void> | undefined;

async function respond(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
  await answersHeld;
  const available = url.searchParams.get('pathname') !== TAKEN_PATH;
  return new Response(JSON.stringify({ available }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The flow, or with `onCreatePage` the dialog alone, its create answered by the story. */
function CreatePageFlowStory({ onCreatePage }: { onCreatePage?: () => Promise<void> }) {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(respond, { preconnect: fetch.preconnect }) }));
    return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  });
  const [open, setOpen] = useState(true);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter>
          {onCreatePage ? (
            <CreatePageDialog open={open} onOpenChange={setOpen} onCreatePage={onCreatePage} site="default" />
          ) : (
            <CreatePageFlow open={open} onOpenChange={setOpen} site="default" />
          )}
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

const meta = {
  component: CreatePageFlow,
  parameters: { layout: 'fullscreen' },
  args: { open: true, onOpenChange: fn(), site: 'default' },
  render: () => <CreatePageFlowStory />,
} satisfies Meta<typeof CreatePageFlow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Typing a title makes the path from it and unlocks Create. */
export const TitleUnlocksCreate: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    await userEvent.type(await dialog.findByTestId('page-title-input'), 'Team');
    await expect(dialog.getByTestId('page-path-input')).toHaveValue('/team');
    await waitFor(() => expect(dialog.getByTestId('create-page-submit')).toBeEnabled());
  },
};

/** A title whose path another page already has leaves Create locked. */
export const TakenPathKeepsCreateLocked: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    await userEvent.type(await dialog.findByTestId('page-title-input'), 'About');
    await expect(dialog.getByTestId('page-path-input')).toHaveValue(TAKEN_PATH);
    await expect(await dialog.findByText('This pathname is already in use')).toBeVisible();
    await expect(dialog.getByTestId('create-page-submit')).toBeDisabled();
  },
};

/** A create held until the story lets it go, counting the calls. */
const heldCreate = { calls: 0, settle: () => {} };
function holdCreate(): Promise<void> {
  heldCreate.calls += 1;
  const { promise, resolve } = Promise.withResolvers<void>();
  heldCreate.settle = resolve;
  return promise;
}

/** While the page is created, Create keeps focus and ignores click, Enter and Space, and its form does not submit. */
export const CreatingIgnoresPresses: Story = {
  render: () => <CreatePageFlowStory onCreatePage={holdCreate} />,
  beforeEach: () => {
    heldCreate.calls = 0;
  },
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    await userEvent.type(await dialog.findByTestId('page-title-input'), 'Team');
    const create = dialog.getByTestId('create-page-submit');
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    await expect(create).toHaveTextContent('Creating...');
    // Pressed during the path check, the create goes out once the path is free.
    await waitFor(() => expect(heldCreate.calls).toBe(1));
    await expectBusyIgnoresPresses(create, () => heldCreate.calls);
    heldCreate.settle();
    await waitFor(() => expect(dialog.queryByRole('dialog')).toBeNull());
  },
};

/**
 * Create pressed by `press` with the real mouse or keyboard, right after the title and before the path check answers,
 * makes one page once the answer comes.
 */
function pressedDuringCheck(press: (real: UserEvent, create: HTMLElement) => Promise<void>): Story {
  return {
    tags: ['!dev', '!autodocs'],
    render: () => <CreatePageFlowStory onCreatePage={holdCreate} />,
    play: async () => {
      const { promise, resolve: answer } = Promise.withResolvers<void>();
      answersHeld = promise;
      heldCreate.calls = 0;
      try {
        const { userEvent: real } = await import('vitest/browser');
        const dialog = within(document.body);
        await real.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
        await real.click(dialog.getByTestId('page-title-input'));
        await real.keyboard('Team');
        const create = dialog.getByTestId('create-page-submit');
        await press(real, create);
        await expect(create).toHaveTextContent('Creating...');
        await expectBusyIgnoresPresses(create, () => heldCreate.calls);
        await expect(heldCreate.calls).toBe(0);
        answer();
        await waitFor(() => expect(heldCreate.calls).toBe(1));
        heldCreate.settle();
        await waitFor(() => expect(dialog.queryByRole('dialog')).toBeNull());
        await expect(heldCreate.calls).toBe(1);
      } finally {
        answer();
        answersHeld = undefined;
      }
    },
  };
}

// Without `force` the click waits until the button is enabled, which an author's does not.
export const ClickDuringCheckMakesOnePage = pressedDuringCheck((real, create) => real.click(create, { force: true }));

export const EnterDuringCheckMakesOnePage = pressedDuringCheck((real) => real.keyboard('{Enter}'));
