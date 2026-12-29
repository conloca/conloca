/// <reference lib="dom" />
import { afterEach, expect, it } from 'bun:test';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GitStatusPanel } from './GitStatusPanel.js';

afterEach(cleanup);

const clean = { isRepo: true, hasChanges: false, changedFiles: 0, ahead: 0, behind: 0, branch: 'main' };

function renderPanel(status: typeof clean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Seeded fresh, so the 5s staleTime keeps the query from fetching.
  queryClient.setQueryData(['git', 'status'], status);
  render(
    <QueryClientProvider client={queryClient}>
      <GitStatusPanel />
    </QueryClientProvider>,
  );
  return queryClient;
}

function primaryButtons(status: typeof clean) {
  renderPanel(status);
  return screen
    .getAllByRole('button')
    .filter((button) => button.className.includes('bg-primary'))
    .map((button) => button.title);
}

it.each([
  ['behind with changes: pull first', { ...clean, behind: 2, hasChanges: true, changedFiles: 3 }, ['Pull from remote']],
  ['changes only: commit', { ...clean, hasChanges: true, changedFiles: 3 }, ['Commit local changes']],
  ['ahead only: push', { ...clean, ahead: 1 }, ['Push to remote']],
  ['clean: nothing', clean, []],
])('only the next git step is primary (%s)', (_name, status, expected) => {
  expect(primaryButtons(status)).toEqual(expected);
});

it.each([
  ['Commit', 'git/commit'],
  ['Push', 'git/push'],
  ['Pull', 'git/pull'],
])('a failed %s shows what the server says until the author dismisses it', async (label, route) => {
  const previous = getContentAPIClient();
  // The action is refused with a reason, and every status read after it fails.
  const message = `Nothing changed.\n- content/default/pages/about.en.mdx\n${label} it again.`;
  const answer = async (input: URL | RequestInfo) =>
    (input instanceof Request ? input.url : input.toString()).endsWith(route)
      ? Response.json({ error: { code: 'GIT_FAILED', message } }, { status: 500 })
      : Response.json({}, { status: 503 });
  setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(answer, { preconnect: () => {} }) }));
  try {
    const queryClient = renderPanel({ ...clean, hasChanges: true, changedFiles: 1, ahead: 1 });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }));
    const dialog = await screen.findByRole('dialog', { name: `${label} failed` });
    expect(dialog.textContent).toContain(message);

    await act(() => queryClient.refetchQueries({ queryKey: ['git', 'status'] }));
    expect(await screen.findByText('Git error')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: `${label} failed` }).textContent).toContain(message);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  } finally {
    setContentAPIClient(previous);
  }
});
