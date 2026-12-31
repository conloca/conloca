import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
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
  args: { value: 'hero', onChange: fn(), options, locale: 'en' },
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

const astroTitle = 'The Best CMS for Astro in 2027: Git-Based and Headless Options Compared';
const unbrokenTitle = 'ChoosingTheRightContentManagementSystemForYourBlog';

/** In the narrow sidebar every line of a title belongs to its option, even beside a group boundary. */
export const LongFragmentTitles: Story = {
  args: {
    value: 'guide',
    options: [
      { value: 'astro', label: astroTitle, category: 'Blog' },
      { value: 'guide', label: unbrokenTitle, category: 'Blog' },
      ...Array.from({ length: 10 }, (_, i) => ({ value: `post-${i}`, label: `Post ${i}`, category: 'Blog' })),
    ],
  },
  beforeEach: () => {
    localStorage.setItem('conloca:recently-used-fragments', JSON.stringify(['astro']));
    return () => localStorage.removeItem('conloca:recently-used-fragments');
  },
  render: function Sidebar(args) {
    const [value, setValue] = useState(args.value);
    return <ContentFragmentSelectorField {...args} value={value} onChange={setValue} />;
  },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Reusable Content Fragment' });
    await userEvent.click(input);
    const list = within(await within(document.body).findByRole('listbox'));
    const recent = list.getByRole('option', { name: astroTitle });
    const selected = list.getByRole('option', { name: unbrokenTitle, selected: true });
    const blog = list.getByText('Blog');
    const check = selected.querySelector('svg');
    if (!check) throw new Error('The selected fragment has no checkmark.');
    const title = document.createRange();
    title.selectNodeContents(list.getByText(astroTitle));
    await waitFor(async () => {
      const text = title.getBoundingClientRect();
      await expect(text.top).toBeGreaterThanOrEqual(list.getByText('Recently used').getBoundingClientRect().bottom);
      await expect(text.bottom).toBeLessThanOrEqual(recent.getBoundingClientRect().bottom);
      await expect(recent.getBoundingClientRect().bottom).toBeLessThanOrEqual(blog.getBoundingClientRect().top);
      await expect(blog.getBoundingClientRect().bottom).toBeLessThanOrEqual(selected.getBoundingClientRect().top);
      await expect(selected.scrollWidth).toBeLessThanOrEqual(selected.clientWidth);
      const label = list.getByText(unbrokenTitle).getBoundingClientRect();
      await expect(check.getBoundingClientRect().right).toBeLessThanOrEqual(label.left);
      await expect(label.bottom).toBeLessThanOrEqual(selected.getBoundingClientRect().bottom);
    });
    const lastLine = Array.from(title.getClientRects()).at(-1);
    if (!lastLine) throw new Error('The recent fragment title is not visible.');
    const hit = document.elementFromPoint(lastLine.left + 2, lastLine.top + lastLine.height / 2);
    if (!(hit instanceof HTMLElement) || !recent.contains(hit)) throw new Error('The last line misses its option.');
    await userEvent.click(hit);
    await waitFor(async () => {
      await expect(input).toHaveValue(astroTitle);
    });

    await userEvent.click(input);
    const reopened = within(await within(document.body).findByRole('listbox'));
    const [chosen, ...below] = reopened.getAllByRole('option');
    await waitFor(() => expect(chosen).toHaveAttribute('data-highlighted'));
    for (const option of below) {
      // oxlint-disable-next-line no-await-in-loop -- one key at a time, each after the last one moved the highlight.
      await userEvent.keyboard('{ArrowDown}');
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await waitFor(() => expect(option).toHaveAttribute('data-highlighted'));
    }
    const last = reopened.getByRole('option', { name: 'Post 9' });
    await waitFor(async () => {
      await expect(last).toHaveAttribute('data-highlighted');
      const box = last.getBoundingClientRect();
      const center = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      await expect(last.contains(center)).toBe(true);
    });
    await userEvent.keyboard('{Enter}');
    await expect(input).toHaveValue('Post 9');
  },
};

export const EscapeTwiceKeepsTheFragment: Story = {
  play: async ({ canvasElement, args }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Reusable Content Fragment' });
    await userEvent.click(input);
    await within(document.body).findByRole('listbox');
    await userEvent.keyboard('{Escape}{Escape}');
    await expect(input).toHaveAttribute('aria-expanded', 'false');
    await expect(args.onChange).not.toHaveBeenCalled();
    await expect(input).toHaveValue('Hero');
  },
};

export const CancellingSearchRestoresTheFragment: Story = {
  play: async ({ canvasElement, args }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Reusable Content Fragment' });
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.keyboard('Bottom');
    await waitFor(() => expect(listedNames(input)).toEqual(['Footer']));
    await userEvent.keyboard('{Escape}');
    await expect(input).toHaveAttribute('aria-expanded', 'false');
    await expect(input).toHaveValue('Hero');
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};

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
