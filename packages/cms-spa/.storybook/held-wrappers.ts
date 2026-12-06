import { expect, waitFor } from 'storybook/test';
import type { HostWrapperInfo } from '../src/components/editor/host-wrapper-plugin.js';

/** The dev server's answer naming the elements around a page's content and its code blocks. */
export interface HostWrappersAnswer {
  content: HostWrapperInfo;
  codeBlock: HostWrapperInfo[] | null;
}

/** A held answer: `release` lets the editor learn it, `restore` puts the real `fetch` back. */
export interface HeldHostWrappers {
  release: () => void;
  restore: () => void;
}

/**
 * Holds the dev server's answer naming the elements around a page's content until `release`, so a story can type
 * across the moment the editor learns them. Every other request goes out as usual.
 */
export function holdHostWrappers(answer: HostWrappersAnswer): HeldHostWrappers {
  const real = window.fetch;
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const held = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes('/api/content-wrapper')) return real(input, init);
    await released;
    return Response.json(answer);
  };
  window.fetch = Object.assign(held, { preconnect: () => {} });
  return {
    release,
    restore: () => {
      window.fetch = real;
    },
  };
}

/**
 * Types `before` at the end of `block`, releases `held`, types `during` while the editor learns the content root and
 * `after` once it has. Every key goes to the element the first keys went to: the editing area is not rebuilt under
 * the caret.
 */
export async function typeAcrossTheWrapperArrival(
  held: HeldHostWrappers,
  answer: HostWrappersAnswer,
  block: HTMLElement,
  [before, during, after]: [string, string, string],
): Promise<void> {
  const { userEvent } = await import('vitest/browser');
  await userEvent.click(block);
  await userEvent.keyboard(`{End}${before}`);
  const focused = document.activeElement;
  await expect(focused).not.toBe(document.body);
  held.release();
  await userEvent.keyboard(during);
  const { tagName, className } = answer.content;
  const root = `${tagName}.${className.split(' ').join('.')} .mdxeditor-root-contenteditable`;
  await waitFor(() => expect(block.ownerDocument.querySelector(root)).not.toBeNull());
  await userEvent.keyboard(after);
  await expect(document.activeElement).toBe(focused);
}
