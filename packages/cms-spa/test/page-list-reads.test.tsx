/// <reference lib="dom" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { notifyManager, onlineManager, type QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { AppRoutes } from '../src/App.js';
import { CMSDashboard } from '../src/components/CMSDashboard.js';
import { PageList } from '../src/components/pages/PageList.js';
import { configureUI } from '../src/ui-config.js';
import { API_ROUTES, clearAPIErrors, mockAPIError, renderWithProviders, setupTestAPI, testApi } from './test-utils.js';

let previousClient: ContentAPIClient;
let previousFetch: typeof fetch;

async function addPage(locale: string, title: string) {
  await testApi.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    meta: { title },
    locales: {
      [locale]: {
        meta: { title },
        pathname: `/${title.toLowerCase()}`,
        content: { puckData: { root: {}, content: [], zones: {} } },
      },
    },
  });
}

/** What each screen says when its page list cannot be shown. */
const FAILURE = { Dashboard: 'Failed to load recent activity', Pages: 'Failed to load pages' };
type Screen = keyof typeof FAILURE;

/** The editor with its menu. As in the app, and unlike the test default, a list outlives the screen that read it. */
async function openEditor(start: Screen) {
  const { queryClient } = renderWithProviders(<AppRoutes />, {}, false);
  queryClient.setQueryDefaults(['sites'], { gcTime: Number.POSITIVE_INFINITY });
  await screen.findByText('Home');
  openScreen(start);
  await screen.findByText('Home');
  return queryClient;
}

function openScreen(name: Screen) {
  fireEvent.click(screen.getByRole('link', { name }));
}

/** Reads every list again, each answered with `status`, and waits until the screen has been told. */
async function failRefresh(queryClient: QueryClient, status: number) {
  mockAPIError(API_ROUTES.SITE_PAGES('default'), status, 'FETCH_ERROR', 'Read failed');
  await act(() => queryClient.refetchQueries());
  const notified = Promise.withResolvers<void>();
  notifyManager.schedule(notified.resolve);
  await act(() => notified.promise);
}

beforeEach(async () => {
  previousClient = getContentAPIClient();
  previousFetch = globalThis.fetch;
  const locales = ['en', 'de', 'fr'];
  setupTestAPI('/__cms/api', { sites: { default: { locales, defaultLocale: 'en' } }, globalLocales: locales });
  await addPage('en', 'Home');
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  clearAPIErrors();
  globalThis.fetch = previousFetch;
  setContentAPIClient(previousClient);
});

test('one language needs no selector; padded search matches without rewriting the field', async () => {
  renderWithProviders(<PageList />, {}, false);
  await screen.findByText('Home');
  expect(screen.queryByTestId('locale-selector')).toBeNull();
  const search = screen.getByLabelText('Search pages');
  for (const value of ['home', 'home ', ' /HOME ', '   ']) {
    fireEvent.change(search, { target: { value } });
    expect(search).toHaveValue(value);
    expect(screen.queryByText('Home') !== null).toBe(true);
  }
});

test('a language with only its own pages leaves the other languages and All available', async () => {
  await addPage('de', 'Kontakt');
  await addPage('fr', 'Accueil');
  renderWithProviders(<PageList />, {}, false);
  const selector = await screen.findByTestId('locale-selector');
  selector.focus();
  fireEvent.change(selector, { target: { value: 'de' } });
  await screen.findByText('Kontakt');
  expect(screen.queryByText('Home')).toBeNull();
  expect(screen.queryByTestId('locale-selector') === selector).toBe(true);
  expect(selector).toHaveFocus();
  expect(within(selector).getByRole('option', { name: 'fr' })).toBeInTheDocument();
  fireEvent.change(selector, { target: { value: 'all' } });
  await screen.findByText('Home');
});

test('offline language selection explains the pause and resumes with the typed search', async () => {
  await addPage('de', 'Kontakt');
  renderWithProviders(<PageList />, {}, false);
  const selector = await screen.findByTestId('locale-selector');
  const search = screen.getByLabelText('Search pages');
  fireEvent.change(search, { target: { value: 'Kontakt' } });
  onlineManager.setOnline(false);
  fireEvent.change(selector, { target: { value: 'de' } });
  expect(screen.queryByText('No pages yet') === null).toBe(true);
  expect(screen.getByText(/offline/i)).toBeInTheDocument();
  expect(selector).toHaveValue('de');
  onlineManager.setOnline(true);
  await screen.findByText('Kontakt');
  expect(search).toHaveValue('Kontakt');
  expect(screen.queryByText(/offline/i)).toBeNull();
});

test('a lost Dashboard refresh keeps the last rows until a successful read replaces them', async () => {
  const serve = globalThis.fetch;
  let loseAnswer = false;
  const read = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await serve(input, init);
    if (loseAnswer) throw new TypeError('Failed to fetch');
    return response;
  };
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: '/__cms/api', fetch: Object.assign(read, { preconnect: serve.preconnect }) }),
  );
  const { queryClient } = renderWithProviders(<CMSDashboard />, {}, false);
  await screen.findByText('Home');
  await addPage('de', 'Kontakt');
  loseAnswer = true;
  await act(() => queryClient.refetchQueries());
  await screen.findByText('Failed to load recent activity');
  expect(screen.queryByText('Home') !== null).toBe(true);
  expect(screen.queryByText('Kontakt')).toBeNull();
  loseAnswer = false;
  await act(() => queryClient.refetchQueries());
  await screen.findByText('Kontakt');
  expect(screen.queryByText('Failed to load recent activity')).toBeNull();
});

test('a refused language read keeps the selector, search and way back to all pages', async () => {
  await addPage('de', 'Kontakt');
  renderWithProviders(<PageList />, {}, false);
  const selector = await screen.findByTestId('locale-selector');
  const search = screen.getByLabelText('Search pages');
  fireEvent.change(search, { target: { value: 'Home' } });
  mockAPIError(API_ROUTES.SITE_PAGES('default'), 403, 'FORBIDDEN', 'No access');
  fireEvent.change(selector, { target: { value: 'de' } });
  await screen.findByText('Failed to load pages');
  expect(screen.queryByText('Home')).toBeNull();
  expect(selector).toHaveValue('de');
  clearAPIErrors();
  fireEvent.change(selector, { target: { value: 'all' } });
  await screen.findByText('Home');
  expect(search).toHaveValue('Home');
});

test('a service outage keeps the Dashboard rows, but a refusal hides them until a good answer', async () => {
  const { queryClient } = renderWithProviders(<CMSDashboard />, {}, false);
  await screen.findByText('Home');
  const failedRefresh = async (status: number, visible: boolean) => {
    await failRefresh(queryClient, status);
    expect(screen.getByText('Failed to load recent activity')).toBeInTheDocument();
    expect(screen.queryByText('Home') !== null).toBe(visible);
  };
  await failedRefresh(503, true);
  await failedRefresh(403, false);
  await failedRefresh(503, false);
  clearAPIErrors();
  await act(() => queryClient.refetchQueries());
  await screen.findByText('Home');
});

test('three independent readers keep their own search and language', async () => {
  await addPage('de', 'Kontakt');
  const readers = ['de', 'en', 'all'].map((locale) => {
    const { container } = renderWithProviders(<PageList />, {}, false);
    return { locale, view: within(container) };
  });
  await Promise.all(
    readers.map(async ({ locale, view }) => {
      const selector = await view.findByTestId('locale-selector');
      fireEvent.change(selector, { target: { value: locale } });
      if (locale === 'all') fireEvent.change(view.getByLabelText('Search pages'), { target: { value: 'Home ' } });
      await view.findByText(locale === 'de' ? 'Kontakt' : 'Home');
    }),
  );
  for (const { locale, view } of readers) {
    expect(view.getByTestId('locale-selector')).toHaveValue(locale);
    expect(view.queryByText(locale === 'de' ? 'Home' : 'Kontakt')).toBeNull();
    expect(view.getByLabelText('Search pages')).toHaveValue(locale === 'all' ? 'Home ' : '');
  }
});

test('a failed first read in another editor session cannot reuse the last Dashboard', async () => {
  const first = renderWithProviders(<CMSDashboard />, {}, false);
  await screen.findByText('Home');
  first.unmount();
  setupTestAPI('/other/api');
  mockAPIError(API_ROUTES.SITE_PAGES('default'), 503, 'FETCH_ERROR', 'Unavailable');
  renderWithProviders(<CMSDashboard />, {}, false);
  await screen.findByText('Failed to load recent activity');
  expect(screen.queryByText('Home')).toBeNull();
});

test.each<[number, Screen, Screen]>([
  [401, 'Dashboard', 'Pages'],
  [403, 'Dashboard', 'Pages'],
  [401, 'Pages', 'Dashboard'],
  [403, 'Pages', 'Dashboard'],
])('after a %i on %s neither it nor %s shows the rows until a good listing', async (status, start, other) => {
  const queryClient = await openEditor(start);
  const failedRefresh = async (failure: number) => {
    await failRefresh(queryClient, failure);
    expect(screen.getByText(FAILURE[start])).toBeInTheDocument();
    expect(screen.queryByText('Home')).toBeNull();
  };
  const changeScreen = async (name: Screen) => {
    openScreen(name);
    expect(screen.queryByText('Home')).toBeNull();
    await screen.findByText(FAILURE[name]);
    expect(screen.queryByText('Home')).toBeNull();
  };
  await failedRefresh(status);
  await failedRefresh(503);
  await changeScreen(other);
  await changeScreen(start);
  clearAPIErrors();
  await act(() => queryClient.refetchQueries());
  await screen.findByText('Home');
  openScreen(other);
  await screen.findByText('Home');
});

test('an outage keeps the rows on both screens through a change of screen', async () => {
  const queryClient = await openEditor('Dashboard');
  await failRefresh(queryClient, 503);
  const changeScreen = async (name: Screen) => {
    openScreen(name);
    expect(screen.getByText('Home')).toBeInTheDocument();
    await failRefresh(queryClient, 503);
    expect(screen.getByText('Home')).toBeInTheDocument();
  };
  await changeScreen('Pages');
  await changeScreen('Dashboard');
});

test('Pages shows its rows through an outage, not after an answer that is no outage', async () => {
  const queryClient = await openEditor('Pages');
  await failRefresh(queryClient, 503);
  expect(screen.getByText('Home')).toBeInTheDocument();
  await failRefresh(queryClient, 404);
  expect(screen.queryByText('Home')).toBeNull();
  clearAPIErrors();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Home');
});

test('a German refusal that arrives after the return to All hides those rows too', async () => {
  await addPage('de', 'Kontakt');
  const serve = globalThis.fetch;
  const refused = Promise.withResolvers<Response>();
  const read = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.endsWith('locale=de') ? refused.promise : serve(input, init);
  };
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: '/__cms/api', fetch: Object.assign(read, { preconnect: serve.preconnect }) }),
  );
  await openEditor('Pages');
  const selector = screen.getByTestId('locale-selector');
  fireEvent.change(selector, { target: { value: 'de' } });
  fireEvent.change(selector, { target: { value: 'all' } });
  expect(screen.getByText('Home')).toBeInTheDocument();
  await act(async () => refused.resolve(new Response('{}', { status: 403 })));
  await screen.findByText('Failed to load pages');
  expect(screen.queryByText('Home')).toBeNull();
  expect(within(selector).getByRole('option', { name: 'de' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Home');
});

test.each([
  ['two configured languages', ['en', 'de'], undefined],
  ['three configured languages', ['en', 'de', 'fr'], undefined],
  ['no configured language and a list opened in German', undefined, 'de'],
])('an empty German list before the first full one leaves the way back to All: %s', async (_case, list, opened) => {
  configureUI({
    apiBaseUrl: '/__cms/api',
    basename: '/__cms',
    ...(list && { locales: { list, defaultLocale: 'en' } }),
  });
  mockAPIError(API_ROUTES.SITE_PAGES('default'), 503, 'FETCH_ERROR', 'Unavailable');
  renderWithProviders(<PageList selectedLocale={opened} />, {}, false);
  await screen.findByText('Failed to load pages');
  clearAPIErrors();
  const selector = screen.getByTestId<HTMLSelectElement>('locale-selector');
  if (opened) fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  else fireEvent.change(selector, { target: { value: 'de' } });
  await screen.findByRole('table');
  expect(screen.queryByText('Home')).toBeNull();
  expect(Array.from(selector.options, (option) => option.value)).toEqual(['all', ...(list ?? ['de'])]);
  expect(selector).toHaveValue('de');
  fireEvent.change(selector, { target: { value: 'all' } });
  await screen.findByText('Home');
});
