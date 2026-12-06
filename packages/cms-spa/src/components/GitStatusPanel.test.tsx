/// <reference lib="dom" />
import { afterEach, expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { GitStatusPanel } from './GitStatusPanel.js';

afterEach(cleanup);

const clean = { isRepo: true, hasChanges: false, changedFiles: 0, ahead: 0, behind: 0, branch: 'main' };

function primaryButtons(status: typeof clean) {
  const queryClient = new QueryClient();
  // Seeded fresh, so the 5s staleTime keeps the query from fetching.
  queryClient.setQueryData(['git', 'status'], status);
  render(
    <QueryClientProvider client={queryClient}>
      <GitStatusPanel />
    </QueryClientProvider>,
  );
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
