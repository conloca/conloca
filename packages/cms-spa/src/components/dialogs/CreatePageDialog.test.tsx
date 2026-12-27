/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, type Mock, mock, onTestFinished, spyOn, test } from 'bun:test';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { configureUI } from '../../ui-config.js';
import { CreatePageDialog } from './CreatePageDialog.js';

const TAKEN_MESSAGE = 'This pathname is already in use';
const CHECKING_MESSAGE = 'Checking availability...';
const CHECK_FAILED_MESSAGE = 'Could not check if this path is free.';

type Availability = (site: string, pathname: string, excludeId?: string, locale?: string) => Promise<boolean>;

// What a host that does not serve the local CMS routes answers for any path:
// its own HTML shell, with a 200. The dialog must not depend on that request.
const htmlShell = () =>
  Promise.resolve(new Response('<!doctype html><html></html>', { headers: { 'Content-Type': 'text/html' } }));

let previousClient: ContentAPIClient;
let previousFetch: typeof fetch;
let fetchStub: Mock<typeof htmlShell>;

beforeEach(() => {
  previousClient = getContentAPIClient();
  previousFetch = globalThis.fetch;
  fetchStub = mock(htmlShell);
  globalThis.fetch = Object.assign(fetchStub, { preconnect: () => {} });
});

afterEach(() => {
  globalThis.fetch = previousFetch;
  setContentAPIClient(previousClient);
  configureUI({});
});

/** Install the content client the dialog must ask, the way a host does. */
function installClient(answer: Availability) {
  const isPathnameAvailable = mock(answer);
  const client = new ContentAPIClient();
  client.isPathnameAvailable = isPathnameAvailable;
  setContentAPIClient(client);
  return isPathnameAvailable;
}

/** Answers like a site where exactly one page exists, at `taken` in `takenLocale`. */
function onePageAt(taken: string, takenLocale = 'en'): Availability {
  return async (_site, pathname, _excludeId, locale) => !(pathname === taken && locale === takenLocale);
}

type OpenCheck = { resolve: (available: boolean) => void; reject: (error: Error) => void };

/**
 * Install a content client that holds every check open until the test settles
 * it, so the test decides which of two overlapping checks answers first. The
 * returned lookup waits for the dialog to ask about `pathname` and hands over
 * that check.
 */
function installHoldingClient() {
  const open = new Map<string, OpenCheck>();
  installClient(
    (_site, pathname) =>
      new Promise<boolean>((resolve, reject) => {
        open.set(pathname, { resolve, reject });
      }),
  );
  return async function openCheck(pathname: string): Promise<OpenCheck> {
    const check = await waitFor(() => {
      const found = open.get(pathname);
      if (!found) throw new Error(`The dialog has not checked ${pathname} yet`);
      return found;
    });
    open.delete(pathname);
    return check;
  };
}

function typeTitle(title: string) {
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: title } });
}

function typePath(path: string) {
  fireEvent.change(screen.getByLabelText('URL Path'), { target: { value: path } });
}

function createButton() {
  return screen.getByTestId('create-page-submit') as HTMLButtonElement;
}

function localeSelect() {
  return screen.getByLabelText<HTMLSelectElement>('Primary Locale');
}

/** Enter in Title submits the way a browser does: through Create, so not at all while Create is disabled. */
function pressEnterInTitle() {
  const { form } = screen.getByLabelText<HTMLInputElement>('Title');
  if (form && !createButton().disabled) fireEvent.submit(form);
}

function openVisualPage(onCreatePage?: () => void) {
  render(<CreatePageDialog open site="default" onCreatePage={onCreatePage} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Visual page (Puck)' }));
}

/** A failed check is logged; keep that out of the test output. */
function silenceCheckFailureLog() {
  const consoleError = spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => consoleError.mockRestore());
  return consoleError;
}

describe('page type', () => {
  test('requires an explicit choice even with a free path; switching away from a template removes its prefix', async () => {
    configureUI({ templates: { article: { label: 'Article', component: 'Article', pathPrefix: '/articles/' } } });
    const available = installClient(onePageAt('/taken'));
    const create = mock(() => {});
    render(<CreatePageDialog open onCreatePage={create} />);
    typeTitle('Guide');
    await waitFor(() => expect(available).toHaveBeenCalled());
    expect(createButton().disabled).toBe(true);
    expect(screen.queryByLabelText('Template')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Visual page (Puck)' }));
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'article' } });
    expect(screen.getByLabelText<HTMLInputElement>('URL Path').value).toBe('/articles/guide');
    fireEvent.click(screen.getByRole('radio', { name: 'Document page (MDX)' }));
    expect(screen.queryByLabelText('Template')).toBeNull();
    fireEvent.click(createButton());
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        title: 'Guide',
        path: '/guide',
        locale: 'en',
        format: 'mdx',
        mdxPageSource: 'native',
      }),
    );
  });

  test('says a page type is missing once the author types a title, on the choice itself', () => {
    installClient(onePageAt('/taken'));
    render(<CreatePageDialog open />);
    const pageType = screen.getByRole('radiogroup', { name: 'Page type (required)' });
    expect(screen.queryByText('Choose a page type')).toBeNull();

    typeTitle('Guide');

    const missing = screen.getByText('Choose a page type');
    expect(pageType.getAttribute('aria-describedby')).toBe(missing.id);
    expect(pageType.getAttribute('aria-invalid')).toBe('true');
    expect(createButton().disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: 'Visual page (Puck)' }));

    expect(screen.queryByText('Choose a page type')).toBeNull();
    expect(pageType.hasAttribute('aria-describedby')).toBe(false);
    expect(pageType.hasAttribute('aria-invalid')).toBe(false);
  });

  test('creates external documentation without offering native types or templates', async () => {
    configureUI({ templates: { article: { label: 'Article', component: 'Article', pathPrefix: '/articles/' } } });
    const create = mock(() => {});
    installClient(onePageAt('/taken'));
    render(<CreatePageDialog open documentation onCreatePage={create} />);
    typeTitle('Help');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText('Template')).toBeNull();
    fireEvent.click(createButton());
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        title: 'Help',
        path: '/help',
        locale: 'en',
        format: 'mdx',
        mdxPageSource: 'external',
      }),
    );
  });
});

describe('the languages of the site', () => {
  const german = { locales: ['de', 'fr'], defaultLocale: 'de' };

  test('a late answer moves an untouched default, and Create waits for the path check in the new language', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const isPathnameAvailable = installClient(onePageAt('/guide', 'de'));
    const { rerender } = render(<CreatePageDialog open documentation onCreatePage={onCreatePage} />);
    typeTitle('Guide');
    await waitFor(() => expect(isPathnameAvailable).toHaveBeenLastCalledWith('default', '/guide', undefined, 'en'));

    rerender(<CreatePageDialog open documentation onCreatePage={onCreatePage} siteConfig={german} />);

    expect(Array.from(localeSelect().options, (option) => option.value)).toEqual(['de', 'fr']);
    expect(localeSelect().value).toBe('de');
    fireEvent.click(createButton());
    expect(await screen.findByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(isPathnameAvailable).toHaveBeenLastCalledWith('default', '/guide', undefined, 'de');
    expect(onCreatePage).not.toHaveBeenCalled();
    expect(createButton().disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Guide');
  });

  test('an explicit choice survives a late answer that has it and gives way to the default when it does not', async () => {
    configureUI({ locales: { list: ['en', 'fr'], defaultLocale: 'en' } });
    const onCreatePage = mock(() => {});
    const isPathnameAvailable = installClient(onePageAt('/taken'));
    const page = (siteConfig?: { locales: string[]; defaultLocale: string }) => (
      <CreatePageDialog open documentation onCreatePage={onCreatePage} siteConfig={siteConfig} />
    );
    const { rerender } = render(page());
    typeTitle('Guide');
    fireEvent.change(localeSelect(), { target: { value: 'fr' } });

    rerender(page(german));
    expect(localeSelect().value).toBe('fr');
    await waitFor(() => expect(isPathnameAvailable).toHaveBeenLastCalledWith('default', '/guide', undefined, 'fr'));

    rerender(page({ locales: ['de', 'en'], defaultLocale: 'de' }));
    expect(localeSelect().value).toBe('de');
    fireEvent.click(createButton());
    expect(onCreatePage).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(onCreatePage).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Guide', path: '/guide', locale: 'de' }),
      ),
    );
    expect(isPathnameAvailable).toHaveBeenLastCalledWith('default', '/guide', undefined, 'de');
    expect(onCreatePage).toHaveBeenCalledTimes(1);
  });
});

describe('CreatePageDialog pathname check', () => {
  test('warns and blocks Create when the pathname is already in use', async () => {
    configureUI({});
    const isPathnameAvailable = installClient(onePageAt('/contact'));
    openVisualPage();

    typeTitle('Contact');

    expect(await screen.findByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(isPathnameAvailable).toHaveBeenCalledWith('default', '/contact', undefined, 'en');
    expect(fetchStub).not.toHaveBeenCalled();
  });

  test('checks the pathname in the locale the page will be created in', async () => {
    configureUI({ locales: { list: ['en', 'de'], defaultLocale: 'en' } });
    const isPathnameAvailable = installClient(onePageAt('/kontakt', 'de'));
    openVisualPage();

    fireEvent.change(screen.getByLabelText('Primary Locale'), { target: { value: 'de' } });
    typeTitle('Kontakt');

    expect(await screen.findByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(isPathnameAvailable).toHaveBeenCalledWith('default', '/kontakt', undefined, 'de');

    fireEvent.change(screen.getByLabelText('Primary Locale'), { target: { value: 'en' } });

    await waitFor(() => expect(screen.queryByText(TAKEN_MESSAGE) === null).toBe(true));
    expect(createButton().disabled).toBe(false);
    expect(isPathnameAvailable).toHaveBeenCalledWith('default', '/kontakt', undefined, 'en');
    expect(fetchStub).not.toHaveBeenCalled();
  });

  test('lets a free pathname through without a warning', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const isPathnameAvailable = installClient(onePageAt('/contact'));
    openVisualPage(onCreatePage);

    typeTitle('Brand New');
    fireEvent.click(createButton());

    await waitFor(() => expect(onCreatePage).toHaveBeenCalledTimes(1));
    expect(isPathnameAvailable).toHaveBeenCalledWith('default', '/brand-new', undefined, 'en');
    expect(screen.queryByText(TAKEN_MESSAGE)).toBeNull();
  });

  test('sends no create for a new pathname until that pathname is checked, and none when it is taken', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Brand New');
    const brandNew = await openCheck('/brand-new');
    await act(async () => brandNew.resolve(true));
    expect(createButton().disabled).toBe(false);

    // Before the dialog even asks about '/contact', the answer for
    // '/brand-new' must not let a quick click create a page there.
    typePath('/contact');
    fireEvent.click(createButton());
    expect(onCreatePage).not.toHaveBeenCalled();

    const contact = await openCheck('/contact');
    expect(onCreatePage).not.toHaveBeenCalled();
    await act(async () => contact.resolve(false));
    expect(screen.getByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(onCreatePage).not.toHaveBeenCalled();
  });

  test('sends no create for a new locale until the pathname is checked in it, and none when it is taken', async () => {
    configureUI({ locales: { list: ['en', 'de'], defaultLocale: 'en' } });
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Kontakt');
    const english = await openCheck('/kontakt');
    await act(async () => english.resolve(true));
    expect(createButton().disabled).toBe(false);

    fireEvent.change(screen.getByLabelText('Primary Locale'), { target: { value: 'de' } });
    fireEvent.click(createButton());
    expect(onCreatePage).not.toHaveBeenCalled();

    const german = await openCheck('/kontakt');
    expect(onCreatePage).not.toHaveBeenCalled();
    await act(async () => german.resolve(false));
    expect(screen.getByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(onCreatePage).not.toHaveBeenCalled();
  });

  test('ignores a late answer for a pathname the author already moved away from', async () => {
    configureUI({});
    const openCheck = installHoldingClient();
    openVisualPage();

    typeTitle('Contact');
    const contact = await openCheck('/contact');
    typePath('/brand-new');
    const brandNew = await openCheck('/brand-new');
    await act(async () => brandNew.resolve(true));
    expect(createButton().disabled).toBe(false);

    await act(async () => contact.resolve(false));

    expect(screen.queryByText(TAKEN_MESSAGE)).toBeNull();
    expect(createButton().disabled).toBe(false);
  });

  test('keeps waiting for the newer pathname when the abandoned check answers first', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Contact');
    const contact = await openCheck('/contact');
    typePath('/about');
    const about = await openCheck('/about');
    fireEvent.click(createButton());
    expect(await screen.findByText(CHECKING_MESSAGE)).toBeTruthy();

    await act(async () => contact.resolve(true));

    expect(onCreatePage).not.toHaveBeenCalled();
    expect(createButton().textContent).toBe('Creating...');
    expect(screen.getByText(CHECKING_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(TAKEN_MESSAGE)).toBeNull();

    await act(async () => about.resolve(true));

    expect(onCreatePage).toHaveBeenCalledTimes(1);
    expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/about' }));
    expect(createButton().disabled).toBe(false);
    expect(screen.queryByText(CHECKING_MESSAGE)).toBeNull();
    expect(screen.queryByText(TAKEN_MESSAGE)).toBeNull();
  });

  test('keeps the last answer and keeps waiting when the abandoned check fails first', async () => {
    configureUI({});
    const consoleError = silenceCheckFailureLog();
    const openCheck = installHoldingClient();
    openVisualPage();

    typeTitle('About');
    const firstAbout = await openCheck('/about');
    await act(async () => firstAbout.resolve(false));
    expect(screen.getByText(TAKEN_MESSAGE)).toBeTruthy();
    // The author tries another pathname, then goes back before that check answers.
    typePath('/contact');
    const contact = await openCheck('/contact');
    typePath('/about');
    const about = await openCheck('/about');
    expect(await screen.findByText(CHECKING_MESSAGE)).toBeTruthy();

    await act(async () => contact.reject(new Error('network down')));

    expect(consoleError).toHaveBeenCalledWith('Failed to check pathname availability:', expect.any(Error));
    expect(createButton().disabled).toBe(false);
    expect(screen.getByText(CHECKING_MESSAGE)).toBeTruthy();
    expect(screen.getByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(CHECK_FAILED_MESSAGE)).toBeNull();

    await act(async () => about.resolve(false));

    expect(createButton().disabled).toBe(true);
    expect(screen.queryByText(CHECKING_MESSAGE)).toBeNull();
    expect(screen.getByText(TAKEN_MESSAGE)).toBeTruthy();
  });

  test('waits before saying it is checking, even after an abandoned slow check', async () => {
    configureUI({});
    const openCheck = installHoldingClient();
    openVisualPage();

    typeTitle('Contact');
    const contact = await openCheck('/contact');
    typePath('/brand-new');
    const brandNew = await openCheck('/brand-new');
    await act(async () => brandNew.resolve(true));
    expect(createButton().disabled).toBe(false);
    // The dialog says it is checking only once a check has run for 500ms; let
    // the abandoned '/contact' check outlive that before it finally answers.
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    await act(async () => contact.resolve(true));

    typePath('/slow');

    expect(screen.queryByText(CHECKING_MESSAGE)).toBeNull();
    expect(await screen.findByText(CHECKING_MESSAGE)).toBeTruthy();
  });
});

describe('CreatePageDialog when Create is pressed before the path check answers', () => {
  const templates = { landing: { label: 'Landing page', component: 'LandingTemplate' } };
  const presses = { click: () => fireEvent.click(createButton()), Enter: pressEnterInTitle };

  test.each([
    { press: 'click', moment: 'before the check is sent' },
    { press: 'click', moment: 'while the check is unanswered' },
    { press: 'Enter', moment: 'before the check is sent' },
    { press: 'Enter', moment: 'while the check is unanswered' },
  ] as const)('$press $moment makes one page, once the path is free', async ({ press, moment }) => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Team');
    if (moment === 'before the check is sent') presses[press]();
    const team = await openCheck('/team');
    if (moment === 'while the check is unanswered') presses[press]();

    expect(createButton().textContent).toBe('Creating...');
    expect(createButton().getAttribute('aria-disabled')).toBe('true');
    expect(onCreatePage).not.toHaveBeenCalled();

    await act(async () => team.resolve(true));

    expect(onCreatePage).toHaveBeenCalledTimes(1);
    expect(onCreatePage).toHaveBeenCalledWith({
      title: 'Team',
      path: '/team',
      locale: 'en',
      format: 'puck',
      template: 'blank',
    });
  });

  test('makes a document page with the description typed after the click', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    render(<CreatePageDialog open onCreatePage={onCreatePage} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Document page (MDX)' }));

    typeTitle('Guide');
    fireEvent.click(createButton());
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'How to start' } });
    const guide = await openCheck('/guide');
    await act(async () => guide.resolve(true));

    expect(onCreatePage).toHaveBeenCalledTimes(1);
    expect(onCreatePage).toHaveBeenCalledWith({
      title: 'Guide',
      path: '/guide',
      locale: 'en',
      format: 'mdx',
      mdxPageSource: 'native',
      description: 'How to start',
    });
  });

  test('makes one page for a double click', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Team');
    fireEvent.click(createButton());
    fireEvent.click(createButton());
    const team = await openCheck('/team');
    await act(async () => team.resolve(true));

    expect(onCreatePage).toHaveBeenCalledTimes(1);
  });

  test('makes no page at a taken path, and says why', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Contact');
    fireEvent.click(createButton());
    const contact = await openCheck('/contact');
    await act(async () => contact.resolve(false));

    expect(screen.getByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(createButton().textContent).toBe('Create');
    expect(createButton().disabled).toBe(true);
    expect(onCreatePage).not.toHaveBeenCalled();
  });

  test('makes no page after a failed check, nor when a second try finds the path free', async () => {
    configureUI({});
    silenceCheckFailureLog();
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Contact');
    fireEvent.click(createButton());
    const contact = await openCheck('/contact');
    await act(async () => contact.reject(new TypeError('Failed to fetch')));

    expect(screen.getByText(CHECK_FAILED_MESSAGE)).toBeTruthy();
    expect(createButton().textContent).toBe('Create');
    expect(createButton().disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const retry = await openCheck('/contact');
    await act(async () => retry.resolve(true));

    expect(createButton().disabled).toBe(false);
    expect(onCreatePage).not.toHaveBeenCalled();
  });

  // The path is typed, so a new title, template or page type leaves it, and its running check, as they are.
  test.each([
    { changed: 'title', change: () => typeTitle('Our team'), checked: '/crew' },
    { changed: 'path', change: () => typePath('/people'), checked: '/people' },
    {
      changed: 'language',
      change: () => fireEvent.change(localeSelect(), { target: { value: 'de' } }),
      checked: '/crew',
    },
    {
      changed: 'template',
      change: () => fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'landing' } }),
      checked: '/crew',
    },
    {
      changed: 'page type',
      change: () => fireEvent.click(screen.getByRole('radio', { name: 'Document page (MDX)' })),
      checked: '/crew',
    },
  ])('a change of $changed after the click drops it', async ({ change, checked }) => {
    configureUI({ templates, locales: { list: ['en', 'de'], defaultLocale: 'en' } });
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);

    typeTitle('Team');
    typePath('/crew');
    fireEvent.click(createButton());
    expect(createButton().textContent).toBe('Creating...');
    change();

    expect(createButton().textContent).toBe('Create');
    const check = await openCheck(checked);
    await act(async () => check.resolve(true));
    expect(onCreatePage).not.toHaveBeenCalled();
    expect(createButton().disabled).toBe(false);
  });

  test('a language that moves with a late answer about the site drops the click', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    const { rerender } = render(<CreatePageDialog open documentation onCreatePage={onCreatePage} />);
    typeTitle('Guide');
    fireEvent.click(createButton());

    const german = { locales: ['de', 'fr'], defaultLocale: 'de' };
    rerender(<CreatePageDialog open documentation onCreatePage={onCreatePage} siteConfig={german} />);

    const guide = await openCheck('/guide');
    await act(async () => guide.resolve(true));
    expect(onCreatePage).not.toHaveBeenCalled();
  });

  test('Cancel after the click makes no page', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const onOpenChange = mock(() => {});
    const openCheck = installHoldingClient();
    render(<CreatePageDialog open documentation onCreatePage={onCreatePage} onOpenChange={onOpenChange} />);

    typeTitle('Team');
    fireEvent.click(createButton());
    const team = await openCheck('/team');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await act(async () => team.resolve(true));

    expect(onCreatePage).not.toHaveBeenCalled();
  });

  test('Escape after the click asks, and makes no page even for an author who stays', async () => {
    configureUI({});
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    render(<CreatePageDialog open documentation onCreatePage={onCreatePage} />);

    typeTitle('Team');
    fireEvent.click(createButton());
    const team = await openCheck('/team');
    fireEvent.keyDown(screen.getByTestId('page-title-input'), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    await act(async () => team.resolve(true));

    expect(onCreatePage).not.toHaveBeenCalled();
    expect(createButton().disabled).toBe(false);
  });

  test.each([
    { answer: 'taken', settle: (check: OpenCheck) => check.resolve(false) },
    { answer: 'failed', settle: (check: OpenCheck) => check.reject(new Error('network down')) },
  ])('a $answer answer for an earlier path does not hold back the click for the next one', async ({ settle }) => {
    configureUI({});
    silenceCheckFailureLog();
    const onCreatePage = mock(() => {});
    const openCheck = installHoldingClient();
    openVisualPage(onCreatePage);
    typeTitle('Contact');
    const contact = await openCheck('/contact');
    await act(async () => settle(contact));
    expect(createButton().disabled).toBe(true);

    typePath('/contact-us');
    fireEvent.click(createButton());
    const contactUs = await openCheck('/contact-us');
    await act(async () => contactUs.resolve(true));

    expect(onCreatePage).toHaveBeenCalledTimes(1);
    expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/contact-us' }));
  });

  test('stays off while the check runs for a path without a title', () => {
    configureUI({});
    installHoldingClient();
    openVisualPage();

    typePath('/team');

    expect(createButton().disabled).toBe(true);
  });
});

describe('CreatePageDialog with a template whose pages live under a path prefix', () => {
  const blogTemplate = { blog: { label: 'Blog Post', component: 'BlogPostTemplate', pathPrefix: '/blog/' } };

  function chooseTemplate(key: string) {
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: key } });
  }

  test('checks the path under the prefix when the author types one without it, and says so', async () => {
    configureUI({ templates: blogTemplate });
    const isPathnameAvailable = installClient(onePageAt('/blog/hello'));
    openVisualPage();

    chooseTemplate('blog');
    typePath('/hello');

    expect(await screen.findByText(TAKEN_MESSAGE)).toBeTruthy();
    expect(screen.getByText('The page will be created at /blog/hello')).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(isPathnameAvailable).toHaveBeenCalledWith('default', '/blog/hello', undefined, 'en');
    expect(isPathnameAvailable).not.toHaveBeenCalledWith('default', '/hello', undefined, 'en');
  });

  test('creates the page at the path it checked', async () => {
    configureUI({ templates: blogTemplate });
    const onCreatePage = mock(() => {});
    const isPathnameAvailable = installClient(onePageAt('/contact'));
    openVisualPage(onCreatePage);

    chooseTemplate('blog');
    typeTitle('Hello');
    typePath('/hello');
    fireEvent.click(createButton());

    await waitFor(() =>
      expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/blog/hello', template: 'blog' })),
    );
    expect(isPathnameAvailable).not.toHaveBeenCalledWith('default', '/hello', undefined, 'en');
  });

  test('leaves a path that already starts with the prefix as it is', async () => {
    configureUI({ templates: blogTemplate });
    const onCreatePage = mock(() => {});
    installClient(onePageAt('/contact'));
    openVisualPage(onCreatePage);

    chooseTemplate('blog');
    typeTitle('Hello');
    fireEvent.click(createButton());

    await waitFor(() => expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/blog/hello' })));
    expect(screen.queryByText(/The page will be created at/)).toBeNull();
  });

  // A path is under the prefix only when the prefix is its whole first segment, with or without
  // the prefix's trailing slash: '/blogging' is not a blog page, and '/blog' is the blog itself.
  test.each([
    { pathPrefix: '/blog', typed: '/blogging', created: '/blog/blogging' },
    { pathPrefix: '/blog/', typed: '/blog', created: '/blog' },
    { pathPrefix: '/blog', typed: '/blog/post', created: '/blog/post' },
    { pathPrefix: '/blog/', typed: '/blog/post', created: '/blog/post' },
  ])('with the prefix $pathPrefix, checks and creates $typed at $created', async ({ pathPrefix, typed, created }) => {
    configureUI({ templates: { blog: { label: 'Blog Post', component: 'BlogPostTemplate', pathPrefix } } });
    const onCreatePage = mock(() => {});
    const isPathnameAvailable = installClient(onePageAt('/contact'));
    openVisualPage(onCreatePage);

    chooseTemplate('blog');
    typeTitle('Post');
    typePath(typed);
    fireEvent.click(createButton());

    await waitFor(() => expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: created })));
    expect(isPathnameAvailable).toHaveBeenLastCalledWith('default', created, undefined, 'en');
  });
});

describe('CreatePageDialog when the pathname check fails', () => {
  // What the local content API answers when it cannot look the path up at all.
  test.each([
    {
      status: 404,
      error: { code: 'SITE_NOT_FOUND', message: "Site 'default' not found", details: { site: 'default' } },
    },
    { status: 500, error: { code: 'INTERNAL_ERROR', message: 'Failed to check pathname availability' } },
  ])('blocks Create when the local content API answers the check with a $status error', async ({ status, error }) => {
    configureUI({});
    silenceCheckFailureLog();
    fetchStub.mockImplementation(() => Promise.resolve(Response.json({ error }, { status })));
    setContentAPIClient(new ContentAPIClient());
    openVisualPage();

    typeTitle('Contact');

    expect(await screen.findByText(CHECK_FAILED_MESSAGE)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(screen.queryByText(TAKEN_MESSAGE)).toBeNull();
    expect(fetchStub).toHaveBeenCalledWith(expect.stringContaining('/default/pathname-available?pathname=%2Fcontact'));
  });

  test('blocks Create while the host content client cannot check, and lets the author check again', async () => {
    configureUI({});
    silenceCheckFailureLog();
    const openCheck = installHoldingClient();
    openVisualPage();

    typeTitle('Contact');
    const contact = await openCheck('/contact');
    await act(async () => contact.reject(new TypeError('Failed to fetch')));

    expect(screen.getByText(CHECK_FAILED_MESSAGE)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(screen.queryByText(TAKEN_MESSAGE)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const retry = await openCheck('/contact');

    expect(screen.queryByText(CHECK_FAILED_MESSAGE)).toBeNull();
    expect(createButton().disabled).toBe(false);

    await act(async () => retry.resolve(true));

    expect(screen.queryByText(CHECK_FAILED_MESSAGE)).toBeNull();
    expect(createButton().disabled).toBe(false);
  });
});

describe('CreatePageDialog when the author types the URL path', () => {
  const blogTemplate = { blog: { label: 'Blog Post', component: 'BlogPostTemplate', pathPrefix: '/blog/' } };

  function pathInput() {
    return screen.getByLabelText('URL Path') as HTMLInputElement;
  }

  test('keeps the typed path when the title changes afterwards', async () => {
    configureUI({});
    installClient(onePageAt('/contact'));
    openVisualPage();

    typeTitle('Фото галерея');
    typePath('/foto');
    typeTitle('Фото галерея 2024');

    expect(pathInput().value).toBe('/foto');
    await waitFor(() => expect(createButton().disabled).toBe(false));
  });

  test('keeps the typed path when the template changes, and creates the page under its prefix', async () => {
    configureUI({ templates: blogTemplate });
    installClient(onePageAt('/contact'));
    openVisualPage();

    typeTitle('Hello');
    typePath('/greeting');
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'blog' } });

    expect(pathInput().value).toBe('/greeting');
    expect(screen.getByText('The page will be created at /blog/greeting')).toBeTruthy();
    await waitFor(() => expect(createButton().disabled).toBe(false));
  });

  // The path made from the title carries the template's prefix, so the one the author edits from it
  // does too: another template's prefix must replace it, not go in front of it.
  describe('and then picks another template', () => {
    const templates = {
      ...blogTemplate,
      news: { label: 'News', component: 'NewsTemplate', pathPrefix: '/news/' },
    };

    test('moves a path under the old prefix to the new one, keeping what the author typed', async () => {
      configureUI({ templates });
      const onCreatePage = mock(() => {});
      installClient(onePageAt('/contact'));
      openVisualPage(onCreatePage);

      fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'blog' } });
      typeTitle('Hello');
      typePath('/blog/hello-2');
      fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'news' } });

      expect(pathInput().value).toBe('/news/hello-2');
      expect(screen.queryByText(/The page will be created at/)).toBeNull();
      fireEvent.click(createButton());
      await waitFor(() =>
        expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/news/hello-2', template: 'news' })),
      );
    });

    // 'blog/hello-2' is created at '/blog/hello-2' under Blog, so it is under the old prefix too.
    test('moves a path typed without its leading slash', async () => {
      configureUI({ templates });
      const onCreatePage = mock(() => {});
      installClient(onePageAt('/contact'));
      openVisualPage(onCreatePage);

      fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'blog' } });
      typeTitle('Hello');
      typePath('blog/hello-2');
      fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'news' } });

      expect(pathInput().value).toBe('/news/hello-2');
      fireEvent.click(createButton());
      await waitFor(() =>
        expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/news/hello-2', template: 'news' })),
      );
    });

    test('takes the old prefix off when the new template has none', () => {
      configureUI({ templates });
      installClient(onePageAt('/contact'));
      openVisualPage();

      fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'blog' } });
      typeTitle('Hello');
      typePath('/blog/hello-2');
      fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'blank' } });

      expect(pathInput().value).toBe('/hello-2');
    });
  });

  // A document page takes no template, so it takes no template prefix either.
  test('takes the template prefix off when the author switches to a document page', async () => {
    configureUI({ templates: blogTemplate });
    const onCreatePage = mock(() => {});
    installClient(onePageAt('/contact'));
    openVisualPage(onCreatePage);

    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'blog' } });
    typeTitle('Guide');
    typePath('/blog/guide-v2');
    fireEvent.click(screen.getByRole('radio', { name: 'Document page (MDX)' }));

    expect(pathInput().value).toBe('/guide-v2');
    fireEvent.click(createButton());
    await waitFor(() =>
      expect(onCreatePage).toHaveBeenCalledWith(expect.objectContaining({ path: '/guide-v2', format: 'mdx' })),
    );
  });

  test('makes the path from the title again once the author clears it', async () => {
    configureUI({});
    installClient(onePageAt('/contact'));
    openVisualPage();

    typeTitle('Hello');
    typePath('/custom');
    typePath('');
    typeTitle('Hello World');

    expect(pathInput().value).toBe('/hello-world');
    await waitFor(() => expect(createButton().disabled).toBe(false));
  });
});

describe('CreatePageDialog with a title that has no letters a–z or digits', () => {
  const NO_PATH_HINT = 'Type a path: the title has no letters a–z or digits.';

  test('asks the author to type the URL path the title cannot make', () => {
    configureUI({});
    installClient(onePageAt('/contact'));
    openVisualPage();

    typeTitle('Фото галерея');

    expect(screen.getByText(NO_PATH_HINT)).toBeTruthy();
    expect(createButton().disabled).toBe(true);
  });

  test('stops asking once the author types a path', async () => {
    configureUI({});
    installClient(onePageAt('/contact'));
    openVisualPage();

    typeTitle('Фото галерея');
    typePath('/foto');

    expect(screen.queryByText(NO_PATH_HINT)).toBeNull();
    await waitFor(() => expect(createButton().disabled).toBe(false));
  });
});
