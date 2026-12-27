/// <reference lib="dom" />
/**
 * Text typed in a form when the page loads again, the dev server asks for that, or the author goes elsewhere in the
 * editor, and when a library is added to the site's code while the local editor is open. The whole app runs here over
 * the real client, router and files, so what a test expects of a save is read from the files.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetOperations, createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { $getRoot, getNearestEditorFromDOMNode } from 'lexical';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { ReloadHold } from '../src/components/ReloadHold.js';
import { Toaster, toast } from '../src/components/toast.js';
import { setDataSchemas } from '../src/data-schemas.js';
import { setMdxComponents } from '../src/mdx-components.js';
import { definePageSchema } from '../src/page-schema-define.js';
import { setPageSchemas } from '../src/page-schemas.js';
import { setPuckConfig } from '../src/puck-config.js';
import { setSiteRender } from '../src/site-render.js';
import { configureUI } from '../src/ui-config.js';
import { authorImageFields, requiredBio } from './fixtures/typia/host-schemas.js';

let dir: string;
let files: FileSystemContentAPI;
let pageId: string;
/** Goes to a path of the editor, as Back and the controls of a host around it do. */
let goTo: (path: string) => void;
/** Where the editor is now. */
let shownPath: string;
/** While set, a write reaches the server only once this resolves. */
let writesHeld: Promise<void> | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'unsaved-text-'));
  const contentRoot = join(dir, 'content');
  await mkdir(join(dir, 'locks'));
  await mkdir(contentRoot);
  await writeFile(
    join(contentRoot, 'sites.json'),
    JSON.stringify({
      sites: { default: { locales: ['en'], defaultLocale: 'en', mdxPages: join(dir, 'docs') } },
      globalLocales: ['en'],
    }),
  );
  files = await FileSystemContentAPI.create({ contentRoot, lockDir: join(dir, 'locks') });
  const page = await files.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    locales: {
      en: {
        pathname: '/about',
        meta: { title: 'About' },
        content: { puckData: { content: [{ type: 'Text', props: { id: 'text' } }], root: {} } },
      },
    },
  });
  if (!page.id) throw new Error('the page was not created');
  pageId = page.id;
  await files.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type: 'mdx',
    name: 'notice',
    meta: { title: 'Notice' },
    locales: { en: { meta: { title: 'Notice' }, content: { mdx: 'Closed.' } } },
  });
  const assets = new AssetOperations({ assetsPath: join(dir, 'media'), contentRoot });
  const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
  const uploaded = await assets.upload(new File([picture], 'hero.svg', { type: 'image/svg+xml' }));
  if (!uploaded.success) throw new Error(uploaded.error);
  setPuckConfig({ components: {} });
  setDataSchemas({ authors: requiredBio });
});

afterEach(async () => {
  writesHeld = undefined;
  toast.dismiss();
  cleanup();
  configureUI({});
  setPuckConfig({ components: {} });
  setDataSchemas({});
  setMdxComponents([]);
  setPageSchemas({});
  setSiteRender({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

function openEditor(path: string) {
  const routes = createContentAPIRouter(files, {
    contentRoot: join(dir, 'content'),
    assetsPath: join(dir, 'media'),
  });
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    if ((init?.method ?? 'GET') !== 'GET') await writesHeld;
    return routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
  };
  configureUI({
    contentClient: new ContentAPIClient({
      baseUrl: '/__cms/api',
      fetch: Object.assign(transport, { preconnect() {} }),
    }),
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: {
      initialPath: path,
      onNavigate: (next) => {
        shownPath = next;
      },
      subscribe: (navigate) => {
        goTo = (next) => act(() => navigate(next));
        return () => {};
      },
    },
  });
  shownPath = path;
  render(<CmsSpaApp />);
  const { __QUERY_CLIENT__: client } = window;
  if (!client) throw new Error('the app has no query client');
  // Beside the app, as the local editor mounts them.
  render(
    <QueryClientProvider client={client}>
      <Toaster />
      <ReloadHold />
    </QueryClientProvider>,
  );
}

const WAITS = 'The editor will load again once your changes are saved or discarded.';

/** The dev server asks to load the editor again, as astro-cms passes it on. Answers whether it may by now. */
async function serverSendsReload() {
  const waitingFor: Promise<void>[] = [];
  act(() => void window.dispatchEvent(new CustomEvent('conloca:before-reload', { detail: waitingFor })));
  let allowed = false;
  void Promise.all(waitingFor).then(() => {
    allowed = true;
  });
  // Longer than the editor takes to look again whether anything holds the reload.
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  return () => allowed;
}

/** Whether the browser asks before it closes the page or loads it again. */
function asksBeforeReload() {
  const unload = new Event('beforeunload', { cancelable: true });
  act(() => {
    window.dispatchEvent(unload);
  });
  return unload.defaultPrevented;
}

const FROM_THE_NEW_CODE = 'From the new code';

/** The dev server hands the open editor the site's changed code, as after an import was added to it. */
const siteCodeChanges = () =>
  act(async () => {
    setPuckConfig({ components: { Text: { defaultProps: { text: FROM_THE_NEW_CODE }, render: () => <p /> } } });
    setDataSchemas({ authors: requiredBio });
    await Bun.sleep(5);
  });

const showsTheNewCode = () => screen.queryByTestId('mock-puck-data')?.textContent?.includes(FROM_THE_NEW_CODE) === true;

/** Every file under the site's folder, as one text. */
async function onDisk() {
  const names = await readdir(dir, { recursive: true, withFileTypes: true });
  const texts = names
    .filter((entry) => entry.isFile())
    .map(async (entry) => `${entry.name}\n${await readFile(join(entry.parentPath, entry.name), 'utf8')}`);
  return (await Promise.all(texts)).join('\n');
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const fragmentAction = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};
const openMedia = async () => {
  openEditor('/media');
  return screen.findByRole('button', { name: 'Upload' });
};

interface Form {
  form: string;
  open: () => Promise<HTMLElement>;
  typed: string;
  /** Hands the text to the server; without it the form is closed and nothing is stored. */
  save?: (field: HTMLElement) => boolean | Promise<boolean>;
  /** What the files hold then, where it is not the text as typed. */
  stored?: string;
  /** Its window saves what was typed as it closes, or asks a question of its own. */
  ownClosing?: true;
}

const forms: Form[] = [
  {
    form: 'Page settings',
    open: async () => {
      openEditor(`/pages/${pageId}`);
      fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
      return within(await screen.findByRole('dialog')).findByLabelText(/^Description/);
    },
    typed: 'Who we are',
    save: () => press('Save'),
  },
  {
    form: 'the properties of a fragment',
    open: async () => {
      openEditor('/fragments');
      await fragmentAction('Properties');
      return screen.findByLabelText(/^Description/);
    },
    typed: 'Opening hours',
    save: () => press('Save'),
  },
  {
    form: 'a tag of a fragment not entered yet',
    open: async () => {
      openEditor('/fragments');
      await fragmentAction('Properties');
      return screen.findByLabelText(/^Tags/);
    },
    typed: 'seasonal',
    save: (field) => {
      fireEvent.blur(field);
      return press('Save');
    },
  },
  {
    form: 'the new name of a fragment',
    open: async () => {
      openEditor('/fragments');
      await fragmentAction('Rename');
      return screen.findByTestId('fragment-name-input');
    },
    typed: 'opening-hours',
    save: () => press('Rename'),
    stored: 'opening-hours.en.mdx',
  },
  {
    form: 'a new fragment',
    open: async () => {
      openEditor('/fragments');
      await screen.findByText('Notice');
      fireEvent.click(screen.getByTestId('new-fragment-button'));
      return screen.findByTestId('fragment-title-input');
    },
    typed: 'Opening hours',
    save: () => press('Create'),
  },
  {
    form: 'a new page',
    open: async () => {
      openEditor('/pages');
      await screen.findByText('About');
      fireEvent.click(screen.getByTestId('new-page-button'));
      fireEvent.click(await screen.findByTestId('page-format-puck'));
      return screen.getByTestId('page-title-input');
    },
    typed: 'Our team',
    save: async () => {
      await waitFor(() => expect(screen.getByTestId('create-page-submit').hasAttribute('disabled')).toBe(false));
      return press('Create');
    },
  },
  {
    form: 'the alt text of a picture',
    open: async () => {
      await openMedia();
      fireEvent.click(await screen.findByTitle('hero.svg'));
      return screen.findByLabelText('Alt Text');
    },
    typed: 'The team at work',
    save: (field) => fireEvent.blur(field),
    ownClosing: true,
  },
  {
    form: 'the tags of a picture',
    open: async () => {
      await openMedia();
      fireEvent.click(await screen.findByTitle('hero.svg'));
      return screen.findByLabelText('Tags');
    },
    typed: 'office',
    save: (field) => fireEvent.blur(field),
    ownClosing: true,
  },
  {
    form: 'a new media folder',
    open: async () => {
      await openMedia();
      fireEvent.click(await screen.findByTitle('New Folder'));
      return screen.findByTestId('folder-name-input');
    },
    typed: 'campaign',
  },
  {
    form: 'the address of a picture to upload',
    open: async () => {
      fireEvent.click(await openMedia());
      fireEvent.click(await screen.findByRole('tab', { name: 'From URL' }));
      return screen.findByLabelText('Image URL');
    },
    typed: 'https://example.com/hero.png',
  },
  {
    form: 'the ID of a new data entry',
    open: async () => {
      openEditor('/data?new=authors');
      const panel = await screen.findByTestId('edit-data-dialog');
      fireEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
      return within(panel).findByLabelText('ID');
    },
    typed: 'ada',
    save: () => {
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Ada Lovelace' } });
      return press('Create');
    },
    stored: 'ada.en.json',
    ownClosing: true,
  },
  {
    form: 'a new data entry',
    open: async () => {
      openEditor('/data?new=authors');
      return within(await screen.findByTestId('edit-data-dialog')).findByLabelText(/^Name/);
    },
    typed: 'Ada Lovelace',
    save: () => press('Create'),
    ownClosing: true,
  },
];

describe('text typed in a form', () => {
  test.each(forms)('$form: holds a reload the dev server sends, which the author sees and can take', async (form) => {
    const field = await form.open();
    expect((await serverSendsReload())()).toBe(true);
    fireEvent.input(field, { target: { value: form.typed } });

    const isAllowed = await serverSendsReload();
    expect(isAllowed()).toBe(false);
    expect(field).toHaveValue(form.typed);
    const notice = screen.getByText(WAITS);
    // Where the author can reach it: everything outside an open window is inert.
    expect(notice.closest('[role="dialog"]')).not.toBeNull();
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    try {
      press('Reload now');
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      reload.mockRestore();
    }
    // The browser asks then; whoever stays still has the text, and the reload still waits.
    expect(isAllowed()).toBe(false);
    expect(field).toHaveValue(form.typed);

    if (form.save) await form.save(field);
    else press('Cancel');
    await waitFor(() => expect(isAllowed()).toBe(true));
    await waitFor(() => expect(screen.queryByText(WAITS) === null).toBe(true));
    // Create opens what it made, which leaves nothing behind.
    expect(screen.queryByRole('button', { name: 'Leave' }) === null).toBe(true);
  });

  test.each(forms)('$form: is asked about before the editor shows something else', async (form) => {
    const field = await form.open();
    const start = shownPath;
    fireEvent.input(field, { target: { value: form.typed } });
    // A field that keeps its text to itself says so in a task of its own.
    await act(() => Bun.sleep(5));

    goTo('/');
    press(/^(Keep editing|Cancel)$/);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep editing' }) === null).toBe(true));
    expect(shownPath).toBe(start);
    expect(field.isConnected).toBe(true);
    expect(field).toHaveValue(form.typed);

    goTo('/');
    fireEvent.click(await screen.findByRole('button', { name: /^(Leave|Discard)$/ }));
    await screen.findByRole('heading', { name: 'Dashboard' });
    expect(asksBeforeReload()).toBe(false);
  });

  test('Escape answers the question about leaving, and the window under it stays open', async () => {
    openEditor(`/pages/${pageId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
    const field = await within(await screen.findByRole('dialog')).findByLabelText(/^Description/);
    fireEvent.input(field, { target: { value: 'Who we are' } });
    goTo('/');
    const question = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    fireEvent.keyDown(within(question).getByRole('button', { name: 'Keep editing' }), { key: 'Escape' });
    await waitFor(() => expect(question.isConnected).toBe(false));
    expect(field.isConnected).toBe(true);
    expect(field).toHaveValue('Who we are');
  });

  test('a form that was only opened does not stop the editor from showing something else', async () => {
    openEditor(`/pages/${pageId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
    await within(await screen.findByRole('dialog')).findByLabelText(/^Description/);
    goTo('/');
    await screen.findByRole('heading', { name: 'Dashboard' });
  });

  test.each(forms)('$form: is asked about before a reload and outlives a change to the site’s code', async (form) => {
    const field = await form.open();
    fireEvent.focus(field);
    expect(asksBeforeReload()).toBe(false);
    fireEvent.change(field, { target: { value: form.typed } });
    expect(asksBeforeReload()).toBe(true);

    await siteCodeChanges();
    expect(field.isConnected).toBe(true);
    expect(field).toHaveValue(form.typed);
    expect(asksBeforeReload()).toBe(true);

    if (form.save) {
      await form.save(field);
      await waitFor(async () => expect((await onDisk()).includes(form.stored ?? form.typed)).toBe(true));
    } else {
      press('Cancel');
    }
    await waitFor(() => expect(asksBeforeReload()).toBe(false));
  });

  test.each([
    ['at once where nothing is typed', ''],
    ['once the typed text is gone', 'Who we are'],
  ])('a change to the site’s code reaches an open page %s', async (_, typed) => {
    openEditor(`/pages/${pageId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
    const settings = within(await screen.findByRole('dialog'));
    if (typed) fireEvent.change(await settings.findByLabelText(/^Description/), { target: { value: typed } });
    await siteCodeChanges();
    if (typed) {
      expect(showsTheNewCode()).toBe(false);
      press('Cancel');
    }
    await waitFor(() => expect(showsTheNewCode()).toBe(true));
  });
});

const clickBeside = () => {
  const backdrop = document.querySelector('[data-slot="dialog-backdrop"]');
  if (!backdrop) throw new Error('the window has no backdrop');
  // A window closes on the click that completes a press beside it, not on the press alone.
  fireEvent.pointerDown(backdrop);
  return fireEvent.click(backdrop);
};
const pressEscape = (target: HTMLElement) => fireEvent.keyDown(target, { key: 'Escape' });
const asked = () => screen.queryByRole('dialog', { name: 'Leave without saving?' }) !== null;

/** What closes a window besides its Cancel. */
const closings: [string, (field: HTMLElement) => boolean][] = [
  ['Escape', pressEscape],
  ['a click beside it', clickBeside],
  ['its X', () => press('Close')],
];
const closedWindows = forms
  .filter((form) => !form.ownClosing)
  .flatMap((form) => closings.map(([how, close]) => ({ form: form.form, how, window: form, close })));

/** Opens the form with its window ready to be closed: it listens for clicks beside it a tick after it opens. */
async function openWindow(form: Form) {
  const field = await form.open();
  await act(() => Bun.sleep(5));
  return field;
}
async function typeInto(field: HTMLElement, value: string) {
  fireEvent.input(field, { target: { value } });
  // A field that keeps its text to itself says so in a task of its own.
  await act(() => Bun.sleep(5));
}
const windowGone = (field: HTMLElement) => waitFor(() => expect(field.isConnected).toBe(false));

describe('a window closed over its text', () => {
  test.each(closedWindows)(
    '$form, by $how: asks, and Leave closes it with nothing stored',
    async ({ window: form, close }) => {
      const field = await openWindow(form);
      await typeInto(field, form.typed);

      close(field);
      // At once: a question that had to load first would leave the window unanswered without a network.
      expect(asked()).toBe(true);
      press('Leave');
      await windowGone(field);
      expect(screen.queryByRole('dialog') === null).toBe(true);
      expect(asksBeforeReload()).toBe(false);
      expect((await onDisk()).includes(form.typed)).toBe(false);
    },
  );

  test.each(closedWindows)(
    '$form, by $how: Keep editing keeps the text, to be saved or typed on',
    async ({ window: form, close }) => {
      const field = await openWindow(form);
      await typeInto(field, form.typed);

      close(field);
      const question = await screen.findByRole('dialog', { name: 'Leave without saving?' });
      press('Keep editing');
      await waitFor(() => expect(question.isConnected).toBe(false));
      expect(field.isConnected).toBe(true);
      expect(field).toHaveValue(form.typed);

      if (!form.save) return;
      await form.save(field);
      await waitFor(async () => expect((await onDisk()).includes(form.stored ?? form.typed)).toBe(true));
      await windowGone(field);
    },
  );

  test.each(closedWindows)(
    '$form, by $how: closes at once with nothing typed, or all of it removed',
    async ({ window: form, close }) => {
      const untouched = await openWindow(form);
      close(untouched);
      await windowGone(untouched);
      cleanup();

      const field = await openWindow(form);
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error('not a field');
      const { value } = field;
      await typeInto(field, form.typed);
      await typeInto(field, value);
      close(field);
      await windowGone(field);
    },
  );

  test.each(forms.filter((form) => !form.ownClosing))('$form: Cancel closes at once', async (form) => {
    const field = await openWindow(form);
    await typeInto(field, form.typed);
    press('Cancel');
    await windowGone(field);
    expect(screen.queryByRole('dialog') === null).toBe(true);
  });

  const formNamed = (name: string) => {
    const form = forms.find((candidate) => candidate.form === name);
    if (!form) throw new Error(`no form is ${name}`);
    return form;
  };

  test.each<[string, boolean, (field: HTMLElement) => Promise<void>]>([
    [
      'Leave',
      false,
      async (field) => {
        pressEscape(field);
        press('Leave');
      },
    ],
    [
      'Cancel',
      false,
      async () => {
        press('Cancel');
      },
    ],
    [
      'Create',
      true,
      async (field) => {
        await formNamed('a new page').save?.(field);
      },
    ],
  ])('New page opened again after %s is empty, and closes at once', async (_how, stores, end) => {
    const field = await openWindow(formNamed('a new page'));
    await typeInto(field, 'Our team');
    await end(field);
    await windowGone(field);
    if (stores) {
      await waitFor(() => expect(shownPath).toStartWith('/pages/'));
      goTo('/pages');
    }
    expect((await onDisk()).includes('Our team')).toBe(stores);

    fireEvent.click(await screen.findByTestId('new-page-button'));
    const title = await screen.findByTestId('page-title-input');
    expect(title).toHaveValue('');
    expect(screen.getByTestId('page-path-input')).toHaveValue('');
    await act(() => Bun.sleep(5));
    pressEscape(title);
    expect(asked()).toBe(false);
    await windowGone(title);
  });

  test('a save under way stores the text, and takes the question with the window', async () => {
    const write = Promise.withResolvers<void>();
    writesHeld = write.promise;
    const field = await openWindow(formNamed('Page settings'));
    await typeInto(field, 'Who we are');
    press('Save');
    await screen.findByRole('button', { name: 'Saving…' });

    pressEscape(field);
    await screen.findByRole('dialog', { name: 'Leave without saving?' });
    write.resolve();
    await windowGone(field);
    expect(screen.queryByRole('dialog') === null).toBe(true);
    expect((await onDisk()).includes('Who we are')).toBe(true);
  });

  test('a fragment being created keeps its window open and asks nothing', async () => {
    const write = Promise.withResolvers<void>();
    writesHeld = write.promise;
    const field = await openWindow(formNamed('a new fragment'));
    await typeInto(field, 'Opening hours');
    press('Create');
    await screen.findByRole('button', { name: 'Creating...' });

    pressEscape(field);
    clickBeside();
    await act(() => Bun.sleep(5));
    expect(asked()).toBe(false);
    expect(field.isConnected).toBe(true);
    write.resolve();
    await waitFor(() => expect(shownPath).toStartWith('/fragments/'));
    expect((await onDisk()).includes('Opening hours')).toBe(true);
  });

  test('a window over another is asked about its own text only', async () => {
    setPageSchemas({
      '/about': definePageSchema({
        label: 'About page',
        schema: authorImageFields,
        ui: { featuredImage: { control: 'image', label: 'Featured image' } },
      }),
    });
    const description = await openWindow(formNamed('Page settings'));
    await typeInto(description, 'Who we are');

    const browse = screen.getByRole('button', { name: 'Browse images' });
    fireEvent.click(browse);
    const picker = await screen.findByRole('dialog', { name: 'Select Image' });
    pressEscape(picker);
    await windowGone(picker);
    expect(asked()).toBe(false);

    fireEvent.click(browse);
    const pickerAgain = await screen.findByRole('dialog', { name: 'Select Image' });
    fireEvent.click(within(pickerAgain).getByRole('button', { name: 'Upload' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'From URL' }));
    const address = await screen.findByLabelText('Image URL');
    await typeInto(address, 'https://example.com/hero.png');
    pressEscape(address);
    const question = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    press('Keep editing');
    await windowGone(question);
    // The picker's backdrop is the one on the screen, and the picker is not the window on top.
    clickBeside();
    await act(() => Bun.sleep(5));
    expect(address.isConnected).toBe(true);
    pressEscape(address);
    await screen.findByRole('dialog', { name: 'Leave without saving?' });
    press('Leave');
    await windowGone(address);
    expect(asked()).toBe(false);
    expect(pickerAgain.isConnected).toBe(true);
    pressEscape(pickerAgain);
    await windowGone(pickerAgain);

    expect(description).toHaveValue('Who we are');
    pressEscape(description);
    await screen.findByRole('dialog', { name: 'Leave without saving?' });
  });
});

const TEXTS = `Read [the plan](https://example.com/plan "Plan").

| Day | Hours |
| --- | --- |
| Monday | Closed |

\`\`\`ts title="hours.ts"
export {};
\`\`\`
`;

/** Opens a saved fragment that holds `mdx`. */
async function openText(mdx: string) {
  const fragment = await files.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type: 'mdx',
    name: 'hours',
    meta: { title: 'Hours' },
    locales: { en: { meta: { title: 'Hours' }, content: { mdx } } },
  });
  openEditor(`/fragments/${fragment.id}`);
}

/** Opens a page of the site's documentation that holds `mdx`. */
async function openDocumentation(mdx: string) {
  const page = await files.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'mdx',
    mdxPageSource: 'external',
    locales: { en: { pathname: '/hours', meta: { title: 'Hours' }, content: { mdx } } },
  });
  openEditor(`/pages/${page.id}`);
}

/** Opens a saved fragment that holds a link, a table and a code block. */
async function openTexts() {
  await openText(TEXTS);
  await screen.findByLabelText('Code block filename');
}

const editorOf = (element: Element | null) => {
  const editor = getNearestEditorFromDOMNode(element);
  if (!editor) throw new Error('no text editor there');
  return editor;
};

const saveButton = () => screen.getByRole('button', { name: /^Save( edits)?$/ });

/** Saves the open text and waits until its file holds `text`. */
async function saveTexts(text: string) {
  await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled', 'true'));
  fireEvent.click(saveButton());
  await waitFor(async () => expect(await onDisk()).toContain(text));
  await waitFor(() => expect(asksBeforeReload()).toBe(false));
}

const openLink = async () => {
  await openTexts();
  const text = await screen.findByText('the plan');
  const main = editorOf(text);
  act(() => main.getRootElement()?.focus());
  act(() =>
    main.update(
      () =>
        $getRoot()
          .getAllTextNodes()
          .find((node) => node.getTextContent() === 'the plan')
          ?.select(2, 2),
      { discrete: true },
    ),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Edit link URL' }));
  await screen.findByLabelText('Link title');
  expect(asksBeforeReload()).toBe(false);
};
const typeInLink = (name: string, value: string) => {
  const field = document.querySelector(`input[name="${name}"]`);
  if (!field) throw new Error(`no ${name} field`);
  fireEvent.input(field, { target: { value } });
};

const drawn = (selector: string) =>
  waitFor(() => {
    const field = document.querySelector<HTMLElement>(selector);
    if (!field) throw new Error('the component is not drawn');
    return field;
  });

describe('text typed in a field of the text editor that is not in the document yet', () => {
  test('the filename of a code block is asked about before a reload and saved without leaving it', async () => {
    await openTexts();
    const field = screen.getByLabelText('Code block filename');
    fireEvent.focus(field);
    expect(asksBeforeReload()).toBe(false);
    // Only a space more: leaving the field would write nothing.
    fireEvent.input(field, { target: { value: 'hours.ts ' } });
    expect(asksBeforeReload()).toBe(false);
    fireEvent.input(field, { target: { value: 'opening-hours.ts' } });
    expect(asksBeforeReload()).toBe(true);
    await saveTexts('title="opening-hours.ts"');
  });

  describe('a component', () => {
    const STEPS = '<Steps title="Opening">\n\n- Ring the bell\n\n</Steps>\n';
    let site: ReturnType<typeof spyOn>;
    beforeEach(() => {
      setSiteRender({ vocabulary: defineFragmentComponents({ components: { Steps: () => <hr /> } }) });
      setMdxComponents([
        {
          name: 'Steps',
          kind: 'flow',
          hasChildren: true,
          // A source of its own: renders are cached per source for the whole run.
          import: { from: 'site-steps-of-unsaved-text' },
          props: [{ name: 'title', label: 'Title', type: 'string' }],
        },
      ]);
      // On a documentation page the site draws the component, with its title and its list, and both are typed in there.
      site = spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
          async (_url: URL | RequestInfo, init?: RequestInit) => {
            if (typeof init?.body !== 'string') throw new Error('the render request has no JSON body');
            const { tree }: { tree: { props: { title?: string }; bodyHtml?: string } } = JSON.parse(init.body);
            return new Response(`<p>${tree.props.title ?? ''}</p><ol>${tree.bodyHtml ?? ''}</ol>`);
          },
          { preconnect: fetch.preconnect },
        ),
      );
    });
    afterEach(() => {
      site.mockRestore();
    });

    test.each<[string, string, () => Promise<void>]>([
      [
        'a field of the side panel',
        'title="Closing"',
        async () => {
          await openText(STEPS);
          const block = await drawn('[data-mdx-block="Steps"]');
          fireEvent.mouseDown(block);
          fireEvent.click(block);
          const field = await screen.findByRole('textbox', { name: 'Title' });
          act(() => field.focus());
          expect(asksBeforeReload()).toBe(false);
          fireEvent.input(field, { target: { value: 'Closing' } });
        },
      ],
      ['a text in place', 'title="Closing"', () => typeInPlace('[data-conloca-prop="title"]', 'Closing')],
      ['a list item in place', '- Knock twice', () => typeInPlace('li[data-conloca-listitem]', 'Knock twice')],
    ])('%s is asked about before a reload and saved without leaving it', async (_, stored, type) => {
      await type();
      expect(asksBeforeReload()).toBe(true);
      await saveTexts(stored);
    });

    const typeInPlace = async (selector: string, text: string) => {
      await openDocumentation(STEPS);
      const field = await drawn(selector);
      act(() => field.focus());
      expect(asksBeforeReload()).toBe(false);
      field.textContent = text;
      fireEvent.input(field);
    };
  });

  test.each([
    ['address', 'url', 'https://example.com/opening-hours'],
    ['text', 'text', 'the opening hours'],
    ['title', 'title', 'Opening hours'],
  ])('the %s of a link is asked about before a reload and saved with the dialog', async (_, name, typed) => {
    await openLink();
    typeInLink(name, typed);
    expect(asksBeforeReload()).toBe(true);
    press('Set URL');
    await saveTexts(typed);
  });

  test('a link being typed holds a reload the dev server sends and is asked about before the editor leaves', async () => {
    await openLink();
    const url = 'https://example.com/opening-hours';
    typeInLink('url', url);
    const isAllowed = await serverSendsReload();
    expect(isAllowed()).toBe(false);
    await screen.findByText(WAITS);
    expect(screen.getByRole('button', { name: 'Reload now' })).toBeTruthy();

    goTo('/');
    const question = await screen.findByRole('dialog', { name: /^Save changes/ });
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question.isConnected).toBe(false));
    expect(document.querySelector('input[name="url"]')).toHaveValue(url);

    press('Cancel change');
    await waitFor(() => expect(isAllowed()).toBe(true));
  });

  test('a link dialog is not asked about once cancelled, nor when opened again', async () => {
    await openLink();
    typeInLink('url', 'https://example.com/opening-hours');
    expect(asksBeforeReload()).toBe(true);
    press('Cancel change');
    await waitFor(() => expect(asksBeforeReload()).toBe(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit link URL' }));
    await screen.findByLabelText('Link title');
    expect(asksBeforeReload()).toBe(false);
  });
});
