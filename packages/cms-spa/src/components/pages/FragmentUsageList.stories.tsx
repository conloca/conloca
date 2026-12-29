import { type AssetUsage, ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { FragmentUsageList } from './FragmentUsageList.js';

/**
 * The pages showing a fragment, listed in the delete dialog before the person confirms. The content-API client answers
 * in memory: `hero` is on two pages, `spare` on none, and the first ask about `flaky` fails.
 */

const FIELD = 'content.puckData.content[0].props.fragmentId';
const USING_PAGES: AssetUsage[] = [
  { page: '/about (en)', field: FIELD },
  { page: '/team (de)', field: FIELD },
];

class UsageClient extends ContentAPIClient {
  private asks = 0;

  override async getFragmentUsage(id: string): Promise<AssetUsage[]> {
    this.asks += 1;
    if (id === 'flaky' && this.asks === 1) throw new Error('the usage cannot be read');
    return id === 'spare' ? [] : USING_PAGES;
  }
}

let queryClient: QueryClient;

const meta = {
  component: FragmentUsageList,
  args: { id: 'hero', onSettled: fn() },
  beforeEach: () => {
    setContentAPIClient(new UsageClient({}));
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  },
  decorators: [
    (Story) => (
      <QueryClientProvider client={queryClient}>
        <Story />
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof FragmentUsageList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every page is a list row under the warning, and the caller learns the list is complete. */
export const UsedByTwoPages: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const rows = await canvas.findAllByRole('listitem');
    await expect(rows.map((row) => row.textContent)).toEqual(['/about (en)', '/team (de)']);
    await expect(canvas.getByText(/Its text will disappear from them/)).toBeVisible();
    await waitFor(() => expect(args.onSettled).toHaveBeenLastCalledWith(true));
  },
};

/** No page shows it: nothing is said, and the caller may go on. */
export const Unused: Story = {
  args: { id: 'spare' },
  play: async ({ args, canvasElement }) => {
    await waitFor(() => expect(args.onSettled).toHaveBeenLastCalledWith(true));
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/pages use this fragment/)).toBeNull();
    await expect(canvas.queryByRole('listitem')).toBeNull();
  },
};

/** The first ask fails: the caller is held back until Try again brings the pages. */
export const AskedAgainAfterFailure: Story = {
  args: { id: 'flaky' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Could not check which pages use this fragment.');
    await expect(args.onSettled).not.toHaveBeenCalledWith(true);
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await expect(await canvas.findAllByRole('listitem')).toHaveLength(2);
    await waitFor(() => expect(args.onSettled).toHaveBeenLastCalledWith(true));
  },
};
