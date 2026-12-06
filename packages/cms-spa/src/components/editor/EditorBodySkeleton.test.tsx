import { afterEach, describe, expect, it } from 'bun:test';
import { cleanup, render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { createFakeDocChannel } from '../../../test/fake-doc-channel.js';
import type { DraftToolsHost } from '../../draft-tools.js';
import { configureUI } from '../../ui-config.js';
import { EditorBodySkeleton } from './EditorBodySkeleton.js';

const DRAFT_TOOLS: DraftToolsHost = {
  listConflicts: async () => [],
  resolveConflict: async () => ({ ok: true }),
  discardPage: async () => ({ ok: true }),
  listVersions: async () => [],
  restoreVersion: async () => ({ ok: true, kept: [] }),
  listPageNotes: async () => [],
};

/** The labels of the header's action ghosts, in order. */
function headerActions(container: HTMLElement) {
  const header = container.querySelector('[data-testid="editor-skeleton-header"]');
  return [...(header?.querySelectorAll('button[aria-label]') ?? [])]
    .map((button) => button.getAttribute('aria-label'))
    .filter((label) => label !== 'More actions' && !label?.startsWith('Back to'));
}

function renderFragmentSkeleton() {
  const router = createMemoryRouter(
    [{ path: '/fragments/:id', element: <EditorBodySkeleton label="Loading fragment" header="fragment" /> }],
    { initialEntries: ['/fragments/hero'] },
  );
  return render(<RouterProvider router={router} />);
}

afterEach(() => {
  cleanup();
  configureUI({ docChannel: undefined, draftTools: undefined, siteId: undefined });
});

describe('the fragment header skeleton', () => {
  it("draws the live editor's actions: the preview toggle and, with draft tools, the draft menu", () => {
    configureUI({ docChannel: createFakeDocChannel({ mdx: '' }).channel, draftTools: DRAFT_TOOLS, siteId: 'default' });
    expect(headerActions(renderFragmentSkeleton().container)).toEqual(['Show live preview', 'Page draft']);
  });

  it('draws no draft menu without draft tools, as the loaded header has none', () => {
    configureUI({ docChannel: createFakeDocChannel({ mdx: '' }).channel });
    expect(headerActions(renderFragmentSkeleton().container)).toEqual(['Show live preview']);
  });
});
