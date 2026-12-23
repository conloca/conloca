import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, Suspense, use, useState } from 'react';
import { createMemoryRouter, RouterProvider, useBlocker } from 'react-router-dom';
import { expect, fn, spyOn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import type { Page } from '../../types.js';
import { PageRow } from './PageRow.js';

/** Storybook mounts PageRow inside its table and router; action clicks must stay on the list. */
const page: Page = {
  id: 'home',
  title: 'Home',
  path: '/home',
  type: 'mdx',
  status: 'published',
  modified: new Date('2026-01-10T09:00:00.000Z'),
  locales: ['en'],
};

/** The editor route suspends on a promise the story never settles, so only the pending row shows the tap. */
const editorNeverLoads = new Promise<never>(() => {});
function SuspendedEditor(): never {
  return use(editorNeverLoads);
}

function BlockingList({ block, children }: { block: boolean; children: ReactNode }) {
  const blocker = useBlocker(block);
  return (
    <>
      <p data-testid="blocker-state">{blocker.state}</p>
      <table>
        <tbody>{children}</tbody>
      </table>
    </>
  );
}

/** Location keys the story's router committed, so a story can count navigations. */
const committedLocations = new Set<string>();

/** A data router, as in the app, so `useBlocker` works; `editor: 'suspends'` holds the destination route. */
function PageRowRoutes({ row, editor, block }: { row: ReactNode; editor?: 'suspends'; block: boolean }) {
  const [router] = useState(() => {
    committedLocations.clear();
    const memoryRouter = createMemoryRouter(
      [
        { path: '/pages', element: <BlockingList block={block}>{row}</BlockingList> },
        { path: '/pages/:id', element: editor === 'suspends' ? <SuspendedEditor /> : <h1>Page editor</h1> },
      ],
      { initialEntries: ['/pages'] },
    );
    memoryRouter.subscribe((state) => committedLocations.add(state.location.key));
    return memoryRouter;
  });
  return (
    <Suspense fallback={<p>Route fallback</p>}>
      <RouterProvider router={router} />
    </Suspense>
  );
}

const meta = {
  component: PageRow,
  args: { page, selectedLocale: 'en', isMultiLocale: false, onPreview: fn(), onDelete: fn() },
  decorators: [
    (Story, { parameters }) => (
      <PageRowRoutes row={<Story />} editor={parameters.editor} block={parameters.block === true} />
    ),
  ],
} satisfies Meta<typeof PageRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OpensEditor: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('MDX page')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    await expect(await canvas.findByRole('heading', { name: 'Page editor' })).toBeVisible();
  },
};

export const PageRowShowsOpeningWhileTheEditorLoads: Story = {
  parameters: { editor: 'suspends' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(canvas.getByRole('row')).toHaveAttribute('aria-busy', 'true'));
    await expect(canvas.getByRole('button', { name: 'Home' })).toBeVisible();
    await expect(canvas.queryByText('Route fallback')).not.toBeInTheDocument();
  },
};

export const PageRowOpensOnceOnRepeatedTaps: Story = {
  parameters: { editor: 'suspends' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByRole('button', { name: 'Home' });
    await userEvent.click(title);
    await waitFor(() => expect(canvas.getByRole('row')).toHaveAttribute('aria-busy', 'true'));
    await userEvent.click(title);
    title.focus();
    await userEvent.keyboard('{Enter}{Enter}');
    await expect(committedLocations.size).toBe(1);
  },
};

/** A tap never widens or wraps the title or moves the MDX badge. */
export const PageRowKeepsItsLayoutWhileOpening: Story = {
  parameters: { editor: 'suspends' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByRole('button', { name: 'Home' });
    const badge = canvas.getByText('MDX');
    const before = { title: title.getBoundingClientRect().toJSON(), badge: badge.getBoundingClientRect().toJSON() };
    await userEvent.click(title);
    await waitFor(() => expect(canvas.getByRole('row')).toHaveAttribute('aria-busy', 'true'));
    await expect(title.getBoundingClientRect().toJSON()).toEqual(before.title);
    await expect(badge.getBoundingClientRect().toJSON()).toEqual(before.badge);
  },
};

/** The page icon gives way only when the delayed spinner shows, so a quick open never blinks the icon out. */
export const PageRowKeepsItsIconUntilTheSpinnerShows: Story = {
  parameters: { editor: 'suspends' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(canvas.getByRole('row')).toHaveAttribute('aria-busy', 'true'));
    await expect(getComputedStyle(canvas.getByLabelText('MDX page')).opacity).toBe('1');
  },
};

/** An idle title is exactly as wide as its text, so no spinner space narrows titles on a phone. */
export const PageRowTitleKeepsItsIdleWidth: Story = {
  play: async ({ canvasElement }) => {
    const title = within(canvasElement).getByRole('button', { name: 'Home' });
    const text = document.createRange();
    text.selectNode(title.childNodes[0]);
    await expect(title.getBoundingClientRect().width).toBeCloseTo(text.getBoundingClientRect().width, 1);
  },
};

export const PageRowClearsBusyWhenTheNavigationIsBlocked: Story = {
  parameters: { editor: 'suspends', block: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(canvas.getByTestId('blocker-state')).toHaveTextContent('blocked'));
    await waitFor(() => expect(canvas.getByRole('row')).not.toHaveAttribute('aria-busy'));
    await expect(canvas.getByRole('button', { name: 'Home' })).toBeVisible();
  },
};

/** Keyboard focus on the title draws the row-wide inset ring, not an outline around the title. */
export const TitleKeepsItsRowRing: Story = {
  play: async ({ canvasElement }) => {
    const title = within(canvasElement).getByRole('button', { name: 'Home' });
    await userEvent.tab();
    await expect(title).toHaveFocus();
    await expect(getComputedStyle(title).outlineStyle).toBe('none');
    await expect(getComputedStyle(title, '::after').boxShadow).not.toBe('none');
  },
};

export const PreviewStaysOnList: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Preview Home' }));
    await expect(args.onPreview).toHaveBeenCalledTimes(1);
    await expect(args.onPreview).toHaveBeenCalledWith('/home');
    await expect(args.onDelete).not.toHaveBeenCalled();
    await expect(canvas.getByRole('button', { name: 'Home' })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Page editor' })).not.toBeInTheDocument();
  },
};

export const ShowsHostNotes: Story = {
  args: { notes: ['Waiting for review'] },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByTestId('page-notes-home')).toHaveTextContent('Waiting for review');
  },
};

export const DeleteWholePage: Story = {
  args: { page: { ...page, locales: ['en', 'nl'] }, selectedLocale: 'all', isMultiLocale: true },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByTestId('locale-indicator').map((label) => label.textContent)).toEqual(['en', 'nl']);
    await expect(canvas.getAllByRole('button')).toHaveLength(4);
    await userEvent.click(canvas.getByTestId('page-actions-home'));
    const body = within(document.body);
    await expect((await body.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Delete']);
    await userEvent.click(body.getByRole('menuitem', { name: 'Delete' }));
    await expect(args.onDelete).toHaveBeenCalledTimes(1);
    await expect(args.onDelete).toHaveBeenCalledWith('home');
    await expect(args.onPreview).not.toHaveBeenCalled();
    await expect(canvas.getByRole('button', { name: 'Home' })).toBeVisible();
  },
};

/** The external cross-origin fixture clicks this row with the browser's real clipboard API. */
export const ClipboardBoundary: Story = {};

export const CopyFeedbackExpiresAndRepeats: Story = {
  beforeEach: () => {
    const copy = spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    return () => copy.mockRestore();
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const copy = canvas.getByRole('button', { name: 'Copy path for Home' });
    const idleIcon = copy.innerHTML;
    await userEvent.click(copy);
    await expect(await canvas.findByRole('status')).toHaveTextContent('Copied page path.');
    await expect(copy.innerHTML).not.toBe(idleIcon);
    await waitFor(() => expect(canvas.getByRole('status')).toBeEmptyDOMElement(), { timeout: 3000 });
    // Back to the copy icon.
    await expect(copy.innerHTML).toBe(idleIcon);
    await userEvent.click(copy);
    await expect(await canvas.findByRole('status')).toHaveTextContent('Copied page path.');
    await expect(canvas.getByRole('button', { name: /^Home$/ })).toBeVisible();
  },
};

export const CopyFailureVisible: Story = {
  beforeEach: () => {
    const copy = spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Clipboard refused'));
    return () => copy.mockRestore();
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const copy = canvas.getByRole('button', { name: 'Copy path for Home' });
    const idleIcon = copy.innerHTML;
    await userEvent.click(copy);
    await expect(canvas.getByRole('status')).toHaveTextContent('Could not copy the path. Try again.');
    // The failure icon, in the danger colour.
    await expect(copy.innerHTML).not.toBe(idleIcon);
    await expect(copy).toHaveClass('text-danger');
    await expect(copy.querySelector('svg')).toBeVisible();
    await expect(copy).toHaveAccessibleName('Copy path for Home');
    await expect(canvas.getByRole('button', { name: 'Home' })).toBeVisible();
  },
};

export const CopyFailureVisiblePhone: Story = {
  ...CopyFailureVisible,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};

export const CopyPendingKeyboardFocus: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    let complete: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const write = spyOn(navigator.clipboard, 'writeText').mockReturnValueOnce(pending).mockResolvedValue(undefined);
    try {
      const copy = canvas.getByRole('button', { name: 'Copy path for Home' });
      await userEvent.tab();
      await userEvent.tab();
      await userEvent.tab();
      await expect(copy).toHaveFocus();
      await userEvent.keyboard('{Enter}');
      await expect(copy).toHaveAttribute('aria-disabled', 'true');
      await expect(copy).not.toBeDisabled();
      await expect(copy).toHaveFocus();
      await userEvent.keyboard('{Enter}');
      await expect(write).toHaveBeenCalledTimes(1);
      const status = canvas.getByRole('status');
      await expect(status).toBeEmptyDOMElement();
      complete?.();
      await waitFor(() => expect(status).toHaveTextContent('Copied page path.'));
      await expect(copy).toHaveFocus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      await expect(status).toHaveTextContent('Copied page path.');
      await expect(copy).toHaveFocus();
      await expect(args.onPreview).not.toHaveBeenCalled();
      await expect(args.onDelete).not.toHaveBeenCalled();
      await expect(canvas.getByRole('button', { name: 'Home' })).toBeVisible();
    } finally {
      complete?.();
      write.mockRestore();
    }
  },
};

export const CopyStatusMounted: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const copy = canvas.getByRole('button', { name: 'Copy path for Home' });
    const status = canvas.getByRole('status');
    await expect(status).toBeEmptyDOMElement();
    await expect(status).toHaveAttribute('aria-live', 'polite');
    // The button sits in its tooltip wrapper; the status is that wrapper's sibling.
    await expect(status.parentElement).toBe(copy.parentElement?.parentElement);
    await expect(copy).not.toContainElement(status);
  },
};
