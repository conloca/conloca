/// <reference lib="dom" />
/** An agreement pasted from Word, saved and opened again: the whole app over the real client, router and files. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { $getRoot, getNearestEditorFromDOMNode, type LexicalEditor } from 'lexical';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { configureUI } from '../src/ui-config.js';
import { AGREEMENT, AGREEMENT_MARKDOWN } from './word-agreement.js';

let dir: string;
let files: FileSystemContentAPI;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'word-agreement-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
  );
  files = await FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async () => undefined,
  });
});

afterEach(async () => {
  cleanup();
  configureUI({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

/** Opens the app and answers its text editor once that shows `text`. */
async function open(text: string): Promise<LexicalEditor> {
  cleanup();
  render(<CmsSpaApp />);
  return waitFor(() => {
    const root = document.querySelector<HTMLElement>('[contenteditable="true"]');
    const editor = root && getNearestEditorFromDOMNode(root);
    if (!editor || !root.textContent?.includes(text)) throw new Error('the text is not open');
    return editor;
  });
}

const typeLast = (editor: LexicalEditor, text: string) =>
  act(() => editor.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));

const FILES = {
  page: 'content/default/pages/terms.en.mdx',
  fragment: 'content/fragments/fragments/terms.en.mdx',
};

test.each(['page', 'fragment'] as const)('a %s keeps the clause numbers of an agreement', async (kind) => {
  const collection = `${kind}s`;
  const place =
    kind === 'page'
      ? ({ kind, site: 'default', collection, mdxPageSource: 'native' } as const)
      : ({ kind, collection, name: 'terms' } as const);
  const { id } = await files.createContent({
    ...place,
    type: 'mdx',
    locales: {
      en: { ...(kind === 'page' && { pathname: '/terms' }), meta: { title: 'Terms' }, content: { mdx: 'Old\n' } },
    },
  });
  const writes: number[] = [];
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    const response = await routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
    if (init?.method === 'PUT') writes.push(response.status);
    return response;
  };
  configureUI({
    contentClient: new ContentAPIClient({
      baseUrl: '/__cms/api',
      fetch: Object.assign(transport, { preconnect() {} }),
    }),
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: { initialPath: `/${collection}/${id}`, onNavigate: () => {}, subscribe: () => () => {} },
  });
  /** Saves what is in the editor; answers the text in the file. */
  const save = async () => {
    const button = screen.getByRole('button', { name: /^Save( edits)?$/ });
    await waitFor(() => expect(button.getAttribute('aria-disabled') === 'true').toBe(false));
    const before = writes.length;
    fireEvent.click(button);
    await waitFor(() => expect(writes.slice(before)).toEqual([200]));
    return (await readFile(join(dir, FILES[kind]), 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  };

  const pasting = await open('Old');
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/html', AGREEMENT);
  act(() => {
    pasting.update(() => $getRoot().select(0, $getRoot().getChildrenSize()), { discrete: true });
    pasting
      .getRootElement()
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  expect(await save()).toBe(AGREEMENT_MARKDOWN);

  // The last line changes and changes back: each save writes the whole text anew.
  const last = AGREEMENT_MARKDOWN.split('\n').at(-1) ?? '';
  const reopened = await open(last);
  typeLast(reopened, 'Changed.');
  expect(await save()).toBe(AGREEMENT_MARKDOWN.replace(last, 'Changed.'));
  typeLast(await open('Changed.'), last);
  expect(await save()).toBe(AGREEMENT_MARKDOWN);
});
