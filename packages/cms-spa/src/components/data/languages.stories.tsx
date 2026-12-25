import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { LanguageSelect } from './languages.js';

/** Puts the site's languages in the UI config; returns what puts back the config there was. */
function siteLanguages(list: string[]) {
  const previous = getUIConfig();
  configureUI({ ...previous, locales: { list, defaultLocale: 'en' } });
  return () => configureUI(previous);
}

/** The Data page's language select, on an open entry that has an English version only. */
const meta = {
  component: LanguageSelect,
  args: { value: 'en', entryLocales: ['en'] },
  beforeEach: () => siteLanguages(['en', 'ka']),
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/data?entry=anna']}>
          <Story />
        </MemoryRouter>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof LanguageSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The select names the page language, and says in words which of the site's languages the entry has no version in. */
export const SiteOfTwoLanguages: Story = {
  play: async ({ canvasElement }) => {
    const select = within(canvasElement).getByLabelText('Language');
    await expect(select).toHaveTextContent('English');
    await userEvent.click(select);
    const page = within(canvasElement.ownerDocument.body);
    await expect(await page.findByTestId('locale-option-ka')).toHaveTextContent('Georgian · no version yet');
  },
};

/** A site of one language has nothing to choose, so there is no select. */
export const SiteOfOneLanguage: Story = {
  beforeEach: () => siteLanguages(['en']),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByLabelText('Language')).toBeNull();
  },
};
