import { afterEach, describe, expect, test } from 'bun:test';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import { cleanup, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { MDXEditor } from '../index.js';

afterEach(() => cleanup());

// Opening a document must never rewrite it: auto-link used to wrap URLs in inline code (and a trailing full stop)
// in a link, so the editor reported an edit nobody made.
async function openWithoutInput(markdown: string) {
  const edits: string[] = [];
  const ref = createRef<MDXEditorMethods>();
  const { container } = render(
    <MDXEditor ref={ref} value={markdown} onChange={(value, initial) => (initial ? undefined : edits.push(value))} />,
  );
  await waitFor(() => expect(container.querySelector('[contenteditable]')).toBeTruthy());
  await Bun.sleep(300);
  return { edits, markdown: ref.current?.getMarkdown() };
}

describe('opening markdown with URLs emits no edit', () => {
  for (const markdown of [
    'The connector is `https://app.conloca.com/mcp`.',
    'The connector is `https://app.conloca.com/mcp` and more.',
    'See `www.example.com/path`, then `https://example.com`!',
    'Visit https://example.com/docs.',
    'Visit https://example.com/docs and more.',
  ]) {
    test(markdown, async () => {
      expect(await openWithoutInput(markdown)).toEqual({ edits: [], markdown });
    });
  }
});
