import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { ContentFragmentSelectorField } from './ContentFragmentSelectorField.js';

const options = [
  { value: 'hero', label: 'Hero', description: 'Top of the page', category: 'Layout' },
  { value: 'footer', label: 'Footer', description: 'Bottom of the page', category: 'Layout' },
  { value: 'quote', label: 'Quote', description: 'A pull quote', category: 'Content' },
];

const meta = {
  title: 'Fields/ContentFragmentSelectorField',
  component: ContentFragmentSelectorField,
  args: { value: 'hero', onChange: fn(), options },
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <div className="w-80 p-12 bg-page">{Story()}</div>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof ContentFragmentSelectorField>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Basic: Story = {};

/** Erasing the search text and pressing Escape keeps the fragment; Clear selection is the way to empty the field. */
export const ErasingTheSearchKeepsTheFragment: Story = {
  play: async ({ canvasElement, args }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Reusable Content Fragment' });
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(canvasElement);
    await waitFor(() => expect(input).toHaveValue('Hero'));
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};

/** The names in the input's open list: each option's first line. */
function listedNames(input: HTMLElement) {
  const list = document.getElementById(input.getAttribute('aria-controls') ?? '');
  if (!list) throw new Error('The list is not open.');
  return within(list)
    .getAllByRole('option')
    .map((option) => option.firstElementChild?.nextElementSibling?.firstChild?.textContent);
}

/** The search finds a fragment by its description or its category, not only its name. */
export const SearchesDescriptionAndCategory: Story = {
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Reusable Content Fragment' });
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, 'Bottom');
    await waitFor(() => expect(listedNames(input)).toEqual(['Footer']), { timeout: 3000 });
    await userEvent.clear(input);
    await userEvent.type(input, 'Content');
    await waitFor(() => expect(listedNames(input)).toEqual(['Quote']), { timeout: 3000 });
  },
};

/** A recently used fragment is listed under Recently used, yet its category still finds it. */
export const RecentlyUsedFragmentKeepsItsCategoryInSearch: Story = {
  beforeEach: () => {
    localStorage.setItem('conloca:recently-used-fragments', JSON.stringify(['quote']));
    return () => localStorage.removeItem('conloca:recently-used-fragments');
  },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Reusable Content Fragment' });
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, 'Content');
    await waitFor(() => expect(listedNames(input)).toEqual(['Quote']), { timeout: 3000 });
  },
};
