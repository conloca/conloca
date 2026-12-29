/// <reference lib="dom" />
/**
 * Deleting a fragment from the list, and a write from the list that meets a newer version.
 *
 * The delete sent the version of the fragment's first language only, so a teammate's new text in another language went
 * with it, and it said nothing about the pages that show the fragment.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import {
  type ContentEntry,
  contentEtag,
  ErrorCodes,
  getContentAPIClient,
  localesOf,
} from '@conloca/content-api-client';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FragmentList } from '../src/components/pages/FragmentList.js';
import { mockAPIError, renderWithProviders, setupTestAPI, testApi } from './test-utils.js';

const STALE = 'This entry has been modified by someone else. Would you like to reload and try again?';
const LOCALES = ['en', 'nl', 'fr'];

beforeEach(() => {
  setupTestAPI('/__cms/api', {
    sites: { default: { locales: LOCALES, defaultLocale: 'en' } },
    globalLocales: LOCALES,
  });
});

afterEach(() => {
  cleanup();
  testApi?.clear();
});

async function createFragment(name: string, locales = ['en'], category?: string): Promise<string> {
  const { id } = await testApi.createContent({
    kind: 'fragment',
    collection: 'general',
    type: 'mdx',
    name,
    locales: Object.fromEntries(
      locales.map((locale) => [locale, { meta: { title: name, category }, content: { mdx: `Old ${locale}` } }]),
    ),
  });
  if (!id) throw new Error('fixture was not created');
  return id;
}

const placePage = (pathname: string, fragmentId: string) =>
  testApi.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    locales: {
      en: {
        pathname,
        meta: { title: pathname },
        content: {
          puckData: { root: {}, content: [{ type: 'ContentFragmentSection', props: { id: 's-1', fragmentId } }] },
        },
      },
    },
  });

async function stored(id: string): Promise<ContentEntry> {
  const entry = await testApi.getContent(id);
  if (!entry) throw new Error(`${id} is gone`);
  return entry;
}

async function teammateWrites(id: string, locale: string, data: { mdx?: string; name?: string; title?: string }) {
  const etag = (await stored(id)).locales[locale]?.etag ?? '';
  const { mdx, name, title } = data;
  const result = await testApi.updateLocalized({
    id,
    locale,
    etag,
    data: { ...(name && { name }), ...(title && { meta: { title } }), ...(mdx && { content: { mdx } }) },
  });
  expect(result.success).toBe(true);
}

/** Opens the actions menu of the fragment titled `title` and picks `action`. */
async function choose(title: string, action: string) {
  const card = (await screen.findByRole('heading', { name: title })).closest('[data-testid="fragment-grid"] > div');
  if (!(card instanceof HTMLElement)) throw new Error(`${title} has no card`);
  fireEvent.click(within(card).getByRole('button', { name: /more actions/i }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
}

const confirmButton = () => screen.getByRole('button', { name: 'Confirm Delete' });

/** Confirms once the pages using the fragment are known. */
async function confirmDelete() {
  await waitFor(() => expect(confirmButton()).toBeEnabled());
  fireEvent.click(confirmButton());
}

const list = () => renderWithProviders(<FragmentList />, {}, false);

describe('the pages using a fragment, before it is deleted', () => {
  test('are listed, and Cancel changes nothing', async () => {
    const id = await createFragment('hero');
    await placePage('/about', id);
    await placePage('/team', id);
    list();
    await choose('hero', 'Delete');

    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByText('/about (en)')).toBeTruthy();
    expect(dialog.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['/about (en)', '/team (en)']);
    expect(dialog.getByRole('status').textContent).toBe(
      'These pages use this fragment. Its text will disappear from them.',
    );
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await stored(id)).locales.en?.content.mdx).toBe('Old en');
  });

  test('confirming deletes it all the same, and leaves the page', async () => {
    const id = await createFragment('hero');
    const page = await placePage('/about', id);
    list();
    await choose('hero', 'Delete');
    await screen.findByText('/about (en)');
    await confirmDelete();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await testApi.getContent(id)).toBeNull();
    expect(await testApi.getContent(page.id ?? '')).not.toBeNull();
  });

  test('an unused fragment gets no warning', async () => {
    await createFragment('hero');
    list();
    await choose('hero', 'Delete');

    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(screen.queryByText(/These pages use this fragment/)).toBeNull();
  });

  test('that cannot be read are said to be unknown, and hold the delete until Try again reads them', async () => {
    const id = await createFragment('hero');
    await placePage('/about', id);
    const failing = spyOn(getContentAPIClient(), 'getFragmentUsage').mockRejectedValue(new Error('offline'));
    onTestFinished(() => failing.mockRestore());
    list();
    await choose('hero', 'Delete');

    expect((await screen.findByRole('alert')).textContent).toBe('Could not check which pages use this fragment.');
    expect(confirmButton()).toBeDisabled();
    failing.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('/about (en)')).toBeTruthy();
    expect(confirmButton()).toBeEnabled();
  });
});

describe('deleting a fragment in several languages', () => {
  test.each([[['en']], [['nl']], [['en', 'nl']]])(
    'is refused after a teammate wrote %j, whose text stays',
    async (written) => {
      const id = await createFragment('hero', ['en', 'nl']);
      list();
      await choose('hero', 'Delete');
      await Promise.all(written.map((locale) => teammateWrites(id, locale, { mdx: `New ${locale}` })));
      await confirmDelete();

      const alert = await within(screen.getByRole('dialog')).findByRole('alert');
      expect(alert.textContent).toContain(STALE);
      const { locales } = await stored(id);
      for (const locale of written) expect(locales[locale]?.content.mdx).toBe(`New ${locale}`);
    },
  );

  test('is refused after a teammate added a language', async () => {
    const id = await createFragment('hero', ['en', 'nl']);
    list();
    await choose('hero', 'Delete');
    const entry = await stored(id);
    const { nl } = entry.locales;
    if (!nl) throw new Error('nl fixture is missing');
    testApi.setContent({ ...entry, locales: { ...entry.locales, fr: { ...nl, locale: 'fr', etag: 'added.1' } } });
    await confirmDelete();

    expect((await within(screen.getByRole('dialog')).findByRole('alert')).textContent).toContain(STALE);
    expect(Object.keys((await stored(id)).locales)).toEqual(['en', 'nl', 'fr']);
  });

  test.each([[['en']], [['en', 'nl']], [['en', 'nl', 'fr']]])(
    'names every version of %j, as a server that checks them all needs',
    async (locales) => {
      const id = await createFragment('hero', locales);
      const etags = Array.from(localesOf(await stored(id)), ({ locale, etag }) => [locale, etag]);
      const deletes = spyOn(getContentAPIClient(), 'deleteContent');
      onTestFinished(() => deletes.mockRestore());
      list();
      await choose('hero', 'Delete');
      await confirmDelete();

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(deletes.mock.calls).toEqual([[id, contentEtag(Object.fromEntries(etags))]]);
      expect(await testApi.getContent(id)).toBeNull();
    },
  );
});

describe('a fragment that is gone already', () => {
  test('counts as deleted when another tab deleted it', async () => {
    const id = await createFragment('hero');
    list();
    await choose('hero', 'Delete');
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    await testApi.deleteContent(id, (await stored(id)).locales.en?.etag ?? '');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByTestId('no-fragments-message')).toBeTruthy();
  });

  test('counts as deleted when only the answer was lost', async () => {
    await createFragment('hero');
    const client = getContentAPIClient();
    const deleteContent = client.deleteContent.bind(client);
    const lost = spyOn(client, 'deleteContent').mockImplementation(async (id, etag) => {
      await deleteContent(id, etag);
      throw new TypeError('Failed to fetch');
    });
    onTestFinished(() => lost.mockRestore());
    list();
    await choose('hero', 'Delete');
    await confirmDelete();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByTestId('no-fragments-message')).toBeTruthy();
  });
});

test('deleting the last fragment of the chosen category shows the others', async () => {
  await createFragment('banner', ['en'], 'headers');
  await createFragment('terms', ['en'], 'legal');
  list();
  await screen.findByRole('heading', { name: 'terms' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'headers' } });
  expect(screen.queryByRole('heading', { name: 'terms' })).toBeNull();
  await choose('banner', 'Delete');
  await confirmDelete();

  expect(await screen.findByRole('heading', { name: 'terms' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue('all');
});

const field = (name: string) => screen.getByRole('textbox', { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const save = () => fireEvent.click(screen.getByTestId('save-properties-submit'));

describe('properties typed while the fragment changed elsewhere', () => {
  test('are saved when only its name and text changed, which stay', async () => {
    const id = await createFragment('hero');
    list();
    await choose('hero', 'Properties');
    type('Description', 'Typed');
    await teammateWrites(id, 'en', { name: 'welcome', mdx: 'New text' });
    save();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await stored(id)).locales.en).toMatchObject({
      name: 'welcome',
      meta: { title: 'hero', description: 'Typed' },
      content: { mdx: 'New text' },
    });
  });

  test('stay in the form when a property changed too: it loads that one, and the next Save keeps both', async () => {
    const id = await createFragment('hero');
    list();
    await choose('hero', 'Properties');
    type('Description', 'Typed');
    await teammateWrites(id, 'en', { title: 'Their title' });
    save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Title changed while you were editing. Check it and apply again.');
    expect(field('Description')).toHaveValue('Typed');
    expect(screen.getByDisplayValue('Their title')).toBeTruthy();
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await stored(id)).locales.en?.meta).toMatchObject({ title: 'Their title', description: 'Typed' });
  });

  test('stay in the form when the newer version cannot be read', async () => {
    const id = await createFragment('hero');
    list();
    await choose('hero', 'Properties');
    type('Description', 'Typed');
    await teammateWrites(id, 'en', { name: 'welcome', mdx: 'New text' });
    mockAPIError(`/content/${id}/en`, 500, ErrorCodes.INTERNAL_ERROR, 'down');
    save();

    expect((await screen.findByRole('alert')).textContent).toBe('Failed to save properties. Please try again.');
    expect(field('Description')).toHaveValue('Typed');
  });
});

/** Types a new name in the Rename dialog of `hero`; the answer submits it and reads the stored name. */
async function rename(id: string) {
  list();
  await choose('hero', 'Rename');
  fireEvent.change(screen.getByTestId('fragment-name-input'), { target: { value: 'welcome' } });
  return async () => {
    fireEvent.click(screen.getByTestId('rename-fragment-submit'));
    return (await stored(id)).locales.en?.name;
  };
}

describe('a rename refused for a newer version', () => {
  test('is done when its first answer was lost and it is asked again', async () => {
    const id = await createFragment('hero');
    const client = getContentAPIClient();
    const updateLocalized = client.updateLocalized.bind(client);
    const lost = spyOn(client, 'updateLocalized').mockImplementationOnce(async (input) => {
      await updateLocalized(input);
      // The version the list knows is gone, so asking again with it is refused.
      await teammateWrites(id, 'en', { mdx: 'New text' });
      throw new TypeError('Failed to fetch');
    });
    onTestFinished(() => lost.mockRestore());
    const submit = await rename(id);
    await submit();
    expect((await screen.findByRole('alert')).textContent).toBe('Failed to rename fragment. Please try again.');
    await submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await stored(id)).locales.en).toMatchObject({ name: 'welcome', content: { mdx: 'New text' } });
  });

  test('says so when a teammate gave it another name', async () => {
    const id = await createFragment('hero');
    const submit = await rename(id);
    await teammateWrites(id, 'en', { name: 'intro', mdx: 'New text' });
    await submit();

    expect((await screen.findByRole('alert')).textContent).toContain(STALE);
    expect((await stored(id)).locales.en?.name).toBe('intro');
  });
});
